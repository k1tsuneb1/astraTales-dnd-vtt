import type { Server, Socket } from "socket.io";
import { pool } from "../db/pool";
import {
  applyHitDieSpend,
  applyLongRest,
  applyShortRest,
  normalizeActorData,
} from "../engine/actor";
import { roll } from "../engine/dice";
import {
  getAbilityMod,
  type ActorData,
  type ActorKind,
  type ActorView,
} from "../types/dnd";
import type {
  ClientToServerEvents,
  CombatLogEntry,
  ServerToClientEvents,
  SessionUser,
  SocketData,
} from "../types/events";
import {
  broadcastCombatState,
  campaignRoom,
  ensureCombat,
  gmRoom,
} from "./combat";
import {
  ActorIdSchema,
  ActorRestSchema,
  ActorSaveSchema,
  ActorToCombatSchema,
  parseInput,
} from "./schemas";

type TypedServer = Server<
  ClientToServerEvents,
  ServerToClientEvents,
  Record<string, never>,
  SocketData
>;
type TypedSocket = Socket<
  ClientToServerEvents,
  ServerToClientEvents,
  Record<string, never>,
  SocketData
>;

type ActorRow = {
  id: string;
  campaign_id: string;
  owner_id: string | null;
  owner_name: string | null;
  name: string;
  kind: ActorKind;
  is_hidden: boolean;
  data: Partial<ActorData>;
  updated_at: Date;
};

function toActorView(row: ActorRow): ActorView {
  return {
    id: row.id,
    campaignId: row.campaign_id,
    ownerId: row.owner_id,
    ownerName: row.owner_name,
    name: row.name,
    kind: row.kind,
    isHidden: row.is_hidden,
    data: normalizeActorData(row.data),
    updatedAt: row.updated_at.toISOString(),
  };
}

async function fetchCampaignActors(campaignId: string): Promise<ActorRow[]> {
  const res = await pool.query<ActorRow>(
    `SELECT a.id, a.campaign_id, a.owner_id, u.name AS owner_name,
            a.name, a.kind, a.is_hidden, a.data, a.updated_at
     FROM actors a
     LEFT JOIN users u ON u.id = a.owner_id
     WHERE a.campaign_id = $1
     ORDER BY
       CASE a.kind WHEN 'pc' THEN 0 WHEN 'npc' THEN 1 ELSE 2 END,
       a.name ASC`,
    [campaignId]
  );
  return res.rows;
}

// Фильтрация прав на чтение:
// - GM видит всё (включая скрытых монстров и NPC).
// - Игрок видит своих персонажей и открытых союзных PC (статблоки NPC/монстров не утекают).
function buildActorsViewForUser(rows: ActorRow[], user: SessionUser): ActorView[] {
  const visible =
    user.role === "gm"
      ? rows
      : rows.filter(
          (row) =>
            row.owner_id === user.id || (row.kind === "pc" && !row.is_hidden)
        );
  return visible.map(toActorView);
}

export async function sendActorsStateToSocket(
  socket: TypedSocket,
  user: SessionUser
): Promise<void> {
  const rows = await fetchCampaignActors(user.campaignId);
  socket.emit("actors:state", buildActorsViewForUser(rows, user));
}

// Через fetchSockets() каждому клиенту уходит СВОЯ отфильтрованная копия списка
// (удобно, когда в кампании подключено несколько разных игроков).
async function broadcastActorsState(
  io: TypedServer,
  campaignId: string
): Promise<void> {
  const rows = await fetchCampaignActors(campaignId);
  const sockets = await io.in(campaignRoom(campaignId)).fetchSockets();
  for (const s of sockets) {
    if (!s.data.user) continue;
    s.emit("actors:state", buildActorsViewForUser(rows, s.data.user));
  }
}

export function registerActorHandlers(
  io: TypedServer,
  socket: TypedSocket,
  user: SessionUser
): void {
  // Создание или обновление листа
  socket.on("actor:save", (input, callback) => {
    const ack = typeof callback === "function" ? callback : () => {};

    void (async () => {
      const parsed = parseInput(ActorSaveSchema, input);
      // Приводим data через normalizeActorData (пересчитает БМ по уровню, ограничит HP/истощение)
      const normalized = normalizeActorData(parsed.data as Partial<ActorData>);

      let actorId: string;

      if (!parsed.id) {
        // Игрок может создавать только открытого PC и всегда владеет им сам
        const kind: ActorKind = user.role === "gm" ? parsed.kind : "pc";
        const isHidden =
          user.role === "gm" ? parsed.isHidden ?? kind !== "pc" : false;
        const ownerId = kind === "pc" || user.role === "player" ? user.id : null;

        const inserted = await pool.query<{ id: string }>(
          `INSERT INTO actors (campaign_id, owner_id, name, kind, is_hidden, data)
           VALUES ($1, $2, $3, $4, $5, $6::jsonb)
           RETURNING id`,
          [
            user.campaignId,
            ownerId,
            parsed.name,
            kind,
            isHidden,
            JSON.stringify(normalized),
          ]
        );
        actorId = inserted.rows[0].id;
      } else {
        const existingRes = await pool.query<{
          id: string;
          owner_id: string | null;
          kind: ActorKind;
          is_hidden: boolean;
        }>(
          `SELECT id, owner_id, kind, is_hidden
           FROM actors
           WHERE id = $1 AND campaign_id = $2`,
          [parsed.id, user.campaignId]
        );
        const existing = existingRes.rows[0];
        if (!existing) throw new Error("Лист не найден");

        // Редактировать может либо GM, либо владелец листа
        if (user.role !== "gm" && existing.owner_id !== user.id) {
          throw new Error("Нет прав на редактирование этого листа");
        }

        const kind: ActorKind =
          user.role === "gm" ? parsed.kind : existing.kind;
        const isHidden =
          user.role === "gm"
            ? parsed.isHidden ?? existing.is_hidden
            : existing.is_hidden;

        await pool.query(
          `UPDATE actors
           SET name = $2, kind = $3, is_hidden = $4, data = $5::jsonb, updated_at = now()
           WHERE id = $1`,
          [existing.id, parsed.name, kind, isHidden, JSON.stringify(normalized)]
        );
        actorId = existing.id;
      }

      await broadcastActorsState(io, user.campaignId);
      ack({ ok: true, actorId });
    })().catch((err) => {
      ack({
        ok: false,
        error: err instanceof Error ? err.message : "Не удалось сохранить лист",
      });
    });
  });

  socket.on("actor:delete", (input, callback) => {
    const ack = typeof callback === "function" ? callback : () => {};

    void (async () => {
      const { actorId } = parseInput(ActorIdSchema, input);
      const existingRes = await pool.query<{ id: string; owner_id: string | null }>(
        "SELECT id, owner_id FROM actors WHERE id = $1 AND campaign_id = $2",
        [actorId, user.campaignId]
      );
      const existing = existingRes.rows[0];
      if (!existing) throw new Error("Лист не найден");

      if (user.role !== "gm" && existing.owner_id !== user.id) {
        throw new Error("Нет прав на удаление этого листа");
      }

      await pool.query("DELETE FROM actors WHERE id = $1", [existing.id]);
      await broadcastActorsState(io, user.campaignId);
      ack({ ok: true });
    })().catch((err) => {
      ack({
        ok: false,
        error: err instanceof Error ? err.message : "Не удалось удалить лист",
      });
    });
  });

  // Короткий отдых, длинный отдых и трата кости хитов — строго в транзакции с FOR UPDATE
  socket.on("actor:rest", (input, callback) => {
    const ack = typeof callback === "function" ? callback : () => {};

    void (async () => {
      const parsed = parseInput(ActorRestSchema, input);
      const client = await pool.connect();

      let message = "";
      let rollTotal: number | undefined;
      let healed: number | undefined;
      let logEntry: CombatLogEntry | null = null;
      let logSecret = false;

      try {
        await client.query("BEGIN");
        const res = await client.query<{
          id: string;
          owner_id: string | null;
          name: string;
          is_hidden: boolean;
          data: Partial<ActorData>;
        }>(
          `SELECT id, owner_id, name, is_hidden, data
           FROM actors
           WHERE id = $1 AND campaign_id = $2
           FOR UPDATE`,
          [parsed.actorId, user.campaignId]
        );
        const row = res.rows[0];
        if (!row) throw new Error("Лист не найден");
        if (user.role !== "gm" && row.owner_id !== user.id) {
          throw new Error("Нет прав на изменение этого листа");
        }

        const currentData = normalizeActorData(row.data);
        let nextData: ActorData;

        if (parsed.kind === "short") {
          nextData = applyShortRest(currentData);
          message = "Короткий отдых: магия договора восстановлена";
        } else if (parsed.kind === "long") {
          nextData = applyLongRest(currentData);
          message = "Длинный отдых: HP, ячейки, часть костей хитов восстановлены";
        } else {
          // Трата кости хитов: куб кидает СЕРВЕР, результат пишется и в чат
          const conMod = getAbilityMod(currentData.abilities.con);
          const die = currentData.hitDice?.die ?? 8;
          const expr = `1d${die}${conMod >= 0 ? "+" : ""}${conMod}`;
          const rollResult = roll(expr);
          const spent = applyHitDieSpend(currentData, rollResult.total);

          nextData = spent.data;
          healed = spent.healed;
          rollTotal = rollResult.total;
          message = `Кость хитов (${expr}): выпало ${rollResult.total}, восстановлено ${spent.healed} HP`;

          logSecret = row.is_hidden;
          const payload = {
            label: `${row.name} — Кость хитов (+${spent.healed} HP)`,
            result: rollResult,
          };
          const logRes = await client.query<{ id: string; created_at: Date }>(
            `INSERT INTO combat_log (campaign_id, user_id, event_type, is_secret, payload)
             VALUES ($1, $2, 'roll', $3, $4::jsonb)
             RETURNING id, created_at`,
            [user.campaignId, user.id, logSecret, JSON.stringify(payload)]
          );
          logEntry = {
            id: logRes.rows[0].id,
            eventType: "roll",
            isSecret: logSecret,
            userId: user.id,
            userName: user.name,
            payload,
            createdAt: logRes.rows[0].created_at.toISOString(),
          };
        }

        await client.query(
          "UPDATE actors SET data = $2::jsonb, updated_at = now() WHERE id = $1",
          [row.id, JSON.stringify(nextData)]
        );
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }

      if (logEntry) {
        const target = logSecret
          ? gmRoom(user.campaignId)
          : campaignRoom(user.campaignId);
        io.to(target).emit("log:new", logEntry);
      }

      await broadcastActorsState(io, user.campaignId);
      ack({ ok: true, message, rollTotal, healed });
    })().catch((err) => {
      ack({
        ok: false,
        error: err instanceof Error ? err.message : "Ошибка отдыха",
      });
    });
  });

  // Отправка одного или нескольких экземпляров шаблона в трекер боя (только GM)
  socket.on("actor:toCombat", (input, callback) => {
    const ack = typeof callback === "function" ? callback : () => {};

    void (async () => {
      if (user.role !== "gm") {
        throw new Error("Отправлять в бой может только мастер");
      }
      const parsed = parseInput(ActorToCombatSchema, input);
      const count = parsed.count ?? 1;

      const actorRes = await pool.query<{
        name: string;
        kind: ActorKind;
        is_hidden: boolean;
        data: Partial<ActorData>;
      }>(
        `SELECT name, kind, is_hidden, data
         FROM actors
         WHERE id = $1 AND campaign_id = $2`,
        [parsed.actorId, user.campaignId]
      );
      const actor = actorRes.rows[0];
      if (!actor) throw new Error("Лист не найден");

      const data = normalizeActorData(actor.data);
      const dexMod = getAbilityMod(data.abilities.dex);
      const isHidden = parsed.isHidden ?? actor.is_hidden;

      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const combat = await ensureCombat(user.campaignId, client);
        let firstInsertedId: string | null = null;

        for (let i = 1; i <= count; i++) {
          const combatantName = count > 1 ? `${actor.name} ${i}` : actor.name;
          const init =
            parsed.initiativeMode === "roll"
              ? roll(`1d20${dexMod >= 0 ? "+" : ""}${dexMod}`).total
              : parsed.initiative ?? 10;

          const inserted = await client.query<{ id: string }>(
            `INSERT INTO combatants
               (combat_id, name, kind, initiative, hp_current, hp_max, hp_temp, ac, is_hidden)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
             RETURNING id`,
            [
              combat.id,
              combatantName,
              actor.kind,
              init,
              data.hp.current,
              data.hp.max,
              data.hp.temp,
              data.ac,
              isHidden,
            ]
          );
          if (!firstInsertedId) firstInsertedId = inserted.rows[0].id;
        }

        if (combat.is_active && combat.active_combatant_id === null && firstInsertedId) {
          await client.query(
            "UPDATE combats SET active_combatant_id = $2 WHERE id = $1",
            [combat.id, firstInsertedId]
          );
        }

        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }

      await broadcastCombatState(io, user.campaignId);
      ack({ ok: true });
    })().catch((err) => {
      ack({
        ok: false,
        error: err instanceof Error ? err.message : "Не удалось добавить в бой",
      });
    });
  });
}