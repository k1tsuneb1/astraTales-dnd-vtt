import { resolveSpell } from "./spells";
import Fastify from "fastify";
import { Server } from "socket.io";
// Импортируем проверенный конфиг — подгружает .env и валидирует переменные
import { env } from "../config/env";
import { pool } from "../db/pool";
import { evaluateAttackRoll } from "../engine/attack";
import { roll } from "../engine/dice";
import type { ActorKind } from "../types/dnd";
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
  lockCombat,
  publishEvent,
  saveRolls,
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
import { AreaCastSchema, parseInput, RollCreateSchema, SocketAuthSchema, SpellCastSchema } from "./schemas";
import { getSession, members, registerAuthRoutes } from "./auth";
import { registerUploadRoutes } from "./upload";

import { readLogPage, registerJournalHandlers, sanitizeLogEntryForRole } from "./journal";

const app = Fastify({ logger: true });

const io = new Server<
  ClientToServerEvents,
  ServerToClientEvents,
  Record<string, never>,
  SocketData
>(app.server, {
  cors: { origin: env.corsOrigins },
  allowRequest: (req, done) => {
    done(null, !req.headers.origin || env.corsOrigins.includes(req.headers.origin));
  },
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

registerAuthRoutes(
  app,
  hash => io.in(`session:${hash}`).disconnectSockets(true),
  (id, list) => io.to(campaignRoom(id)).emit("campaign:members", list)
);
registerUploadRoutes(app);

// Middleware Socket.IO: валидируем handshake через общую Zod-схему, роль берём из БД
io.use(async (socket, next) => {
  try {
    const auth = parseInput(SocketAuthSchema, socket.handshake.auth);

    const session = await getSession(socket.request.headers.cookie);
    if (!session) return next(new Error("Сессия истекла. Войди снова"));
    const res = await pool.query<SessionUser>(
      `SELECT id, campaign_id AS "campaignId", name, role FROM users
       WHERE campaign_id = $1 AND account_id = $2`,
      [auth.campaignId, session.id]
    );
    const row = res.rows[0];
    if (!row) return next(new Error("Нет доступа к кампании"));
    socket.data.user = row;
    socket.data.sessionHash = session.token_hash;
    socket.data.expiresAt = session.expires_at.getTime();
    next();
  } catch (err) {
    next(err instanceof Error ? err : new Error("Ошибка авторизации"));
  }
});

// Настройка действует только пока подключён включивший её мастер.
const autoOwners = new Map<string, string>();

io.on("connection", (socket) => {
  const user: SessionUser = socket.data.user;

  void socket.join(`session:${socket.data.sessionHash}`);
  const expiry = setTimeout(() => socket.disconnect(true),
    Math.max(1, socket.data.expiresAt - Date.now()));
  socket.once("disconnect", () => clearTimeout(expiry));
  void socket.join(campaignRoom(user.campaignId));
  const autoEnabled = () => autoOwners.has(user.campaignId);
  function setAuto(enabled: boolean) {
    if (enabled) autoOwners.set(user.campaignId, socket.id);
    else autoOwners.delete(user.campaignId);
    io.to(gmRoom(user.campaignId)).emit("combat:auto", enabled);
  }
  if (user.role === "gm") {
    void socket.join(gmRoom(user.campaignId));
    socket.emit("combat:auto", autoEnabled());
    socket.once("disconnect", () => {
      if (autoOwners.get(user.campaignId) === socket.id) setAuto(false);
    });
  }
  socket.on("combat:auto", (enabled, callback) => {
    if (typeof callback !== "function") return;
    if (user.role !== "gm" || typeof enabled !== "boolean") {
      return callback({ ok: false, error: "Настройка доступна только мастеру" });
    }
    setAuto(enabled);
    callback({ ok: true });
  });

  app.log.info({ user: user.name, role: user.role }, "Сокет подключился");

  registerJournalHandlers(io, socket, user);
  registerCombatHandlers(io, socket, user);
  registerActorHandlers(io, socket, user);
  registerMapHandlers(io, socket, user);

  function publishRoll(entry: CombatLogEntry) {
    if (entry.isSecret) {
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
  }

  function publishChanges(changes: CombatLogEntry[], actors = false, map = false) {
    for (const event of changes) publishEvent(io, user.campaignId, event);
    if (changes.length) void broadcastCombatState(io, user.campaignId).catch(err => app.log.error(err));
    if (changes.length || actors) void broadcastActorsState(io, user.campaignId).catch(err => app.log.error(err));
    if (changes.length || map) void broadcastMapState(io, user.campaignId).catch(err => app.log.error(err));
  }

  socket.on("spell:area", async (input, callback) => {
    if (typeof callback !== "function") return;
    try {
      const cast = parseInput(AreaCastSchema, input);
      const { entries, changes } = await resolveSpell(user, cast, autoEnabled());
      for (const entry of entries) publishRoll(entry);
      callback({ ok: true });
      publishChanges(changes, !!cast.level, "template" in cast.placement);
    } catch (error) {
      callback({ ok: false, error: error instanceof Error ? error.message : "Не удалось применить область" });
    }
  });

  socket.on("spell:cast", async (input, callback) => {
    if (typeof callback !== "function") return;
    try {
      const cast = parseInput(SpellCastSchema, input);
      const { entries: [entry], changes } = await resolveSpell(user, cast, autoEnabled());
      publishRoll(entry);
      callback({ ok: true, entry: sanitizeLogEntryForRole(entry, user.role) });
      publishChanges(changes, !!cast.level);
    } catch (error) {
      callback({ ok: false, error: error instanceof Error ? error.message : "Не удалось применить заклинание" });
    }
  });

  socket.on("roll:create", async (input, callback) => {
    const ack = typeof callback === "function" ? callback : () => {};

    try {
      const data = parseInput(RollCreateSchema, input);
      const label = data.label || "Бросок";
      // Скрытый бросок разрешён только мастеру
      const isSecret = user.role === "gm" && data.isSecret === true;

      const result = roll(data.expression);

      const auto = autoEnabled() && data.rollKind === "damage" && !!data.targetCombatantId;
      const client = await pool.connect();
      let saved;
      try {
        await client.query("BEGIN");
        if (auto) await lockCombat(user.campaignId, client);
        let targetRow: {
          id: string;
          name: string;
          kind: ActorKind;
          ac: number | null;
          is_hidden: boolean;
        } | null = null;

        if (data.targetCombatantId) {
          const tRes = await client.query<{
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

        saved = await saveRolls(client, user, [{ payload, secret: isSecret }], auto);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
      const [entry] = saved.entries;
      publishRoll(entry);
      publishChanges(saved.changes);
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
      socket.emit("campaign:members", await members(user.campaignId));
      const page = await readLogPage(user, { filter: "all", query: "" });
      socket.emit("log:history", page.entries, page.hasMore);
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

app.listen({ port: env.PORT, host: env.NODE_ENV === "test" ? "127.0.0.1" : "0.0.0.0" }).catch((err) => {
  app.log.error(err);
  process.exit(1);
});
