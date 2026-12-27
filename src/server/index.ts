import Fastify from "fastify";
import { Server } from "socket.io";
// Импортируем проверенный конфиг — подгружает .env и валидирует переменные
import { env } from "../config/env";
import { pool } from "../db/pool";
import { evaluateAttackRoll } from "../engine/attack";
import { roll } from "../engine/dice";
import type { ActorKind, UserRole } from "../types/dnd";
import type {
  AttackCheckMeta,
  ClientToServerEvents,
  CombatLogEntry,
  DamageRollMeta,
  ServerToClientEvents,
  SessionUser,
  SocketData,
} from "../types/events";
import {
  broadcastActorsState,
  registerActorHandlers,
  sendActorsStateToSocket,
  setOnActorChanged,
} from "./actors";
import {
  broadcastCombatState,
  campaignRoom,
  gmRoom,
  registerCombatHandlers,
  sendCombatStateToSocket,
  setOnActorsSyncNeeded,
  setOnCombatChanged,
} from "./combat";
import {
  broadcastMapState,
  registerMapHandlers,
  sendMapStateToSocket,
} from "./map";
import { parseInput, RollCreateSchema, SocketAuthSchema } from "./schemas";
import { registerUploadRoutes } from "./upload";

type LogRow = {
  id: string;
  event_type: string;
  is_secret: boolean;
  user_id: string | null;
  user_name: string | null;
  payload: CombatLogEntry["payload"];
  created_at: Date;
};

function toLogEntry(row: LogRow): CombatLogEntry {
  return {
    id: row.id,
    eventType: row.event_type,
    isSecret: row.is_secret,
    userId: row.user_id,
    userName: row.user_name,
    payload: row.payload,
    createdAt: row.created_at.toISOString(),
  };
}

// Скрываем AC монстров и NPC от игроков в журнале (результат hit/miss/crit/fumble оставляем)
function sanitizeLogEntryForRole(
  entry: CombatLogEntry,
  role: UserRole
): CombatLogEntry {
  if (role === "gm") return entry;
  const check = entry.payload.attackCheck;
  if (!check || check.targetKind === "pc" || check.targetAc === null) {
    return entry;
  }
  return {
    ...entry,
    payload: {
      ...entry.payload,
      attackCheck: { ...check, targetAc: null },
    },
  };
}

const app = Fastify({ logger: true });

registerUploadRoutes(app);

const io = new Server<
  ClientToServerEvents,
  ServerToClientEvents,
  Record<string, never>,
  SocketData
>(app.server, {
  cors: { origin: env.corsOrigins },
});

// Живая синхронизация между трекером боя, листами персонажей и картой
setOnCombatChanged(async (campaignId) => {
  await broadcastMapState(io, campaignId);
});

setOnActorsSyncNeeded(async (campaignId) => {
  await broadcastActorsState(io, campaignId);
});

setOnActorChanged(async (campaignId) => {
  await broadcastCombatState(io, campaignId);
  await broadcastMapState(io, campaignId);
});

app.get("/health", async () => {
  await pool.query("SELECT 1");
  return { ok: true };
});

app.post("/api/dev/setup", async () => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const campaignRes = await client.query<{ id: string }>(
      "INSERT INTO campaigns (name) VALUES ($1) RETURNING id",
      ["Dev-кампания AstraTales"]
    );
    const campaignId = campaignRes.rows[0].id;

    const gmRes = await client.query<{ id: string; name: string }>(
      "INSERT INTO users (campaign_id, name, role) VALUES ($1, $2, 'gm') RETURNING id, name",
      [campaignId, "Мастер"]
    );
    const playerRes = await client.query<{ id: string; name: string }>(
      "INSERT INTO users (campaign_id, name, role) VALUES ($1, $2, 'player') RETURNING id, name",
      [campaignId, "Игрок"]
    );

    await client.query("COMMIT");

    return {
      campaignId,
      gm: { ...gmRes.rows[0], role: "gm" as const },
      player: { ...playerRes.rows[0], role: "player" as const },
    };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
});

// Middleware Socket.IO: валидируем handshake через общую Zod-схему, роль берём из БД
io.use(async (socket, next) => {
  try {
    const auth = parseInput(SocketAuthSchema, socket.handshake.auth);

    const res = await pool.query<{
      id: string;
      campaign_id: string;
      name: string;
      role: "gm" | "player";
    }>("SELECT id, campaign_id, name, role FROM users WHERE id = $1", [
      auth.userId,
    ]);

    const row = res.rows[0];
    if (!row) {
      return next(new Error("Пользователь не найден"));
    }

    socket.data.user = {
      id: row.id,
      campaignId: row.campaign_id,
      name: row.name,
      role: row.role,
    };

    next();
  } catch (err) {
    next(err instanceof Error ? err : new Error("Ошибка авторизации"));
  }
});

io.on("connection", (socket) => {
  const user: SessionUser = socket.data.user;

  void socket.join(campaignRoom(user.campaignId));
  if (user.role === "gm") {
    void socket.join(gmRoom(user.campaignId));
  }

  app.log.info({ user: user.name, role: user.role }, "Сокет подключился");

  registerCombatHandlers(io, socket, user);
  registerActorHandlers(io, socket, user);
  registerMapHandlers(io, socket, user);

  socket.on("roll:create", async (input, callback) => {
    const ack = typeof callback === "function" ? callback : () => {};

    try {
      const data = parseInput(RollCreateSchema, input);
      const label = data.label || "Бросок";
      // Скрытый бросок разрешён только мастеру
      const isSecret = user.role === "gm" && data.isSecret === true;

      const result = roll(data.expression);

      let targetRow: {
        id: string;
        name: string;
        kind: ActorKind;
        ac: number | null;
        is_hidden: boolean;
      } | null = null;

      if (data.targetCombatantId) {
        const tRes = await pool.query<{
          id: string;
          name: string;
          kind: ActorKind;
          ac: number | null;
          is_hidden: boolean;
        }>(
          `SELECT cbt.id, cbt.name, cbt.kind, cbt.ac, cbt.is_hidden
           FROM combatants cbt
           JOIN combats c ON c.id = cbt.combat_id
           WHERE cbt.id = $1 AND c.campaign_id = $2`,
          [data.targetCombatantId, user.campaignId]
        );
        const found = tRes.rows[0] ?? null;
        // Игрок не может пробить скрытого участника через подставной UUID
        if (found && (user.role === "gm" || !found.is_hidden)) {
          targetRow = found;
        }
      }

      let attackCheck: AttackCheckMeta | undefined;
      if (data.rollKind === "attack" && targetRow) {
        const check = evaluateAttackRoll(result, targetRow.ac);
        attackCheck = {
          targetCombatantId: targetRow.id,
          targetName: targetRow.name,
          targetKind: targetRow.kind,
          targetAc: targetRow.ac,
          naturalRoll: check.naturalRoll,
          outcome: check.outcome,
        };
      }

      let damageMeta: DamageRollMeta | undefined;
      if (data.rollKind === "damage") {
        damageMeta = {
          targetCombatantId: targetRow?.id ?? null,
          targetName: targetRow?.name ?? null,
          ...(data.damageType ? { damageType: data.damageType } : {}),
        };
      }

      const payload: CombatLogEntry["payload"] = {
        label,
        result,
        ...(data.rollKind ? { rollKind: data.rollKind } : {}),
        ...(attackCheck ? { attackCheck } : {}),
        ...(damageMeta ? { damageMeta } : {}),
      };

      const insertRes = await pool.query<{ id: string; created_at: Date }>(
        `INSERT INTO combat_log (campaign_id, user_id, event_type, is_secret, payload)
         VALUES ($1, $2, 'roll', $3, $4::jsonb)
         RETURNING id, created_at`,
        [user.campaignId, user.id, isSecret, JSON.stringify(payload)]
      );

      const saved = insertRes.rows[0];
      const entry: CombatLogEntry = {
        id: saved.id,
        eventType: "roll",
        isSecret,
        userId: user.id,
        userName: user.name,
        payload,
        createdAt: saved.created_at.toISOString(),
      };

      if (isSecret) {
        io.to(gmRoom(user.campaignId)).emit("log:new", entry);
      } else {
        const playerEntry = sanitizeLogEntryForRole(entry, "player");
        if (playerEntry === entry) {
          io.to(campaignRoom(user.campaignId)).emit("log:new", entry);
        } else {
          io.to(gmRoom(user.campaignId)).emit("log:new", entry);
          io.to(campaignRoom(user.campaignId))
            .except(gmRoom(user.campaignId))
            .emit("log:new", playerEntry);
        }
      }

      ack({ ok: true, entry: sanitizeLogEntryForRole(entry, user.role) });
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Не удалось выполнить бросок";
      ack({ ok: false, error: message });
    }
  });

  socket.on("disconnect", (reason) => {
    app.log.info({ user: user.name, reason }, "Сокет отключился");
  });

  void (async () => {
    try {
      const historyRes = await pool.query<LogRow>(
        `SELECT l.id, l.event_type, l.is_secret, l.user_id,
                u.name AS user_name, l.payload, l.created_at
         FROM combat_log l
         LEFT JOIN users u ON u.id = l.user_id
         WHERE l.campaign_id = $1
           AND ($2::boolean OR l.is_secret = false)
         ORDER BY l.created_at DESC
         LIMIT 50`,
        [user.campaignId, user.role === "gm"]
      );

      socket.emit(
        "log:history",
        historyRes.rows
          .reverse()
          .map((row) => sanitizeLogEntryForRole(toLogEntry(row), user.role))
      );
      await sendCombatStateToSocket(socket, user);
      await sendActorsStateToSocket(socket, user);
      await sendMapStateToSocket(socket, user);
    } catch (err) {
      app.log.error(err, "Не удалось загрузить историю журнала");
    }
  })();
});

async function shutdown() {
  io.close();
  await app.close();
  await pool.end();
  process.exit(0);
}

process.on("SIGINT", () => {
  void shutdown();
});
process.on("SIGTERM", () => {
  void shutdown();
});

app.listen({ port: env.PORT, host: "0.0.0.0" }).catch((err) => {
  app.log.error(err);
  process.exit(1);
});