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
  lockCombat,
  pushCombatUndo,
  recordHpEdit,
  publishEvent,
} from "./combat";
import {
  ActorIdSchema,
  ActorAssignSchema,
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

type ActorChangeListener = (campaignId: string) => Promise<void> | void;
let onActorChanged: ActorChangeListener | null = null;

// Подключается в src/server/index.ts для рассылки карты/боя без циклических импортов
export function setOnActorChanged(listener: ActorChangeListener): void {
  onActorChanged = listener;
}

async function notifySyncedViews(campaignId: string): Promise<void> {
  if (onActorChanged) await onActorChanged(campaignId);
}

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

export async function broadcastActorsState(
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
  // Создание или обновление листа с живой синхронизацией в бой и на карту
  socket.on("actor:save", (input, callback) => {
    const ack = typeof callback === "function" ? callback : () => {};

    void (async () => {
      const parsed = parseInput(ActorSaveSchema, input);
      const normalized = normalizeActorData(parsed.data as Partial<ActorData>);

      let actorId: string;
      let hpEvent: CombatLogEntry | undefined;
      let syncedLinked = false;

      const client = await pool.connect();
      try {
        await client.query("BEGIN");

        if (!parsed.id) {
          const kind: ActorKind = user.role === "gm" ? parsed.kind : "pc";
          const isHidden =
            user.role === "gm" ? parsed.isHidden ?? kind !== "pc" : false;
          const ownerId = kind === "pc" || user.role === "player" ? user.id : null;

          const inserted = await client.query<{ id: string }>(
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
          await lockCombat(user.campaignId, client);

          const existingRes = await client.query<{
            id: string;
            owner_id: string | null;
            name: string;
            kind: ActorKind;
            is_hidden: boolean;
            data: Partial<ActorData>;
          }>(
            `SELECT id, owner_id, name, kind, is_hidden, data
             FROM actors
             WHERE id = $1 AND campaign_id = $2 FOR UPDATE`,
            [parsed.id, user.campaignId]
          );
          const existing = existingRes.rows[0];
          if (!existing) throw new Error("Лист не найден");

          if (user.role !== "gm" && existing.owner_id !== user.id) {
            throw new Error("Нет прав на редактирование этого листа");
          }

          const kind: ActorKind =
            user.role === "gm" ? parsed.kind : existing.kind;
          const isHidden =
            user.role === "gm"
              ? parsed.isHidden ?? existing.is_hidden
              : existing.is_hidden;

          if (existing.data.slotRevision !== normalized.slotRevision) {
            throw new Error("Ячейки изменились. Открой лист заново перед сохранением");
          }
          const previous = normalizeActorData(existing.data).hp;
          hpEvent = await recordHpEdit(client, user, "Лист", parsed.name, previous,
            normalized.hp, existing.is_hidden || isHidden || existing.kind !== "pc" || kind !== "pc");
          if (hpEvent) {
            await pushCombatUndo(user.campaignId, `HP листа — ${parsed.name}`, client,
              undefined, { actorId: existing.id, hp: previous });
          }
          await client.query(
            `UPDATE actors
             SET name = $2, kind = $3, is_hidden = $4, data = $5::jsonb, updated_at = now()
             WHERE id = $1`,
            [existing.id, parsed.name, kind, isHidden, JSON.stringify(normalized)]
          );
          actorId = existing.id;

          const portrait = normalized.portraitUrl || null;
          // У экземпляров шаблона сохраняем собственные HP и заданные мастером имена.
          const hp = normalized.hp;
          const linked = [actorId, existing.name, parsed.name, kind === "pc",
            hp.current, hp.max, hp.temp, user.campaignId];
          const cbtUpd = await client.query(
            `UPDATE combatants cbt
             SET name = linked_name(cbt.name, $2, $3),
                 ac = $9,
                 hp_current = CASE WHEN $4 THEN $5 ELSE cbt.hp_current END,
                 hp_max = CASE WHEN $4 THEN $6 ELSE cbt.hp_max END,
                 hp_temp = CASE WHEN $4 THEN $7 ELSE cbt.hp_temp END
             FROM combats c
             WHERE cbt.actor_id = $1 AND c.id = cbt.combat_id AND c.campaign_id = $8`,
            [...linked, normalized.ac]
          );
          const tokUpd = await client.query(
            `UPDATE tokens t
             SET name = linked_name(t.name, $2, $3),
                 image_url = $9,
                 hp_current = CASE WHEN $4 THEN $5 ELSE t.hp_current END,
                 hp_max = CASE WHEN $4 THEN $6 ELSE t.hp_max END,
                 hp_temp = CASE WHEN $4 THEN $7 ELSE t.hp_temp END
             FROM scenes s
             WHERE t.actor_id = $1 AND s.id = t.scene_id AND s.campaign_id = $8`,
            [...linked, portrait]
          );
          syncedLinked = Boolean(cbtUpd.rowCount || tokUpd.rowCount);
        }

        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }

      if (hpEvent) publishEvent(io, user.campaignId, hpEvent);
      await broadcastActorsState(io, user.campaignId);
      if (syncedLinked || hpEvent) await notifySyncedViews(user.campaignId);
      ack({ ok: true, actorId });
    })().catch((err) => {
      ack({
        ok: false,
        error: err instanceof Error ? err.message : "Не удалось сохранить лист",
      });
    });
  });

  socket.on("actor:assign", async (input, callback) => {
    const ack = typeof callback === "function" ? callback : () => {};
    try {
      if (user.role !== "gm") throw new Error("Только мастер назначает владельцев");
      const { actorId, ownerId } = parseInput(ActorAssignSchema, input);
      const result = await pool.query(
        `UPDATE actors SET owner_id = $1, updated_at = now()
         WHERE id = $2 AND campaign_id = $3
           AND ($1::uuid IS NULL OR EXISTS (
             SELECT 1 FROM users WHERE id = $1 AND campaign_id = $3 AND account_id IS NOT NULL
           ))`,
        [ownerId, actorId, user.campaignId]
      );
      if (!result.rowCount) throw new Error("Лист или участник не найден");
      await broadcastActorsState(io, user.campaignId);
      await notifySyncedViews(user.campaignId);
      ack({ ok: true });
    } catch (err) {
      ack({ ok: false, error: err instanceof Error ? err.message : "Ошибка смены владельца" });
    }
  });

  socket.on("actor:delete", (input, callback) => {
    const ack = typeof callback === "function" ? callback : () => {};

    void (async () => {
      const { actorId } = parseInput(ActorIdSchema, input);
      const deleted = await pool.query(
        "DELETE FROM actors WHERE id = $1 AND campaign_id = $2 AND ($3 OR owner_id = $4)",
        [actorId, user.campaignId, user.role === "gm", user.id]
      );
      if (!deleted.rowCount) throw new Error("Лист не найден или нет прав на удаление");
      await broadcastActorsState(io, user.campaignId);
      await notifySyncedViews(user.campaignId);
      ack({ ok: true });
    })().catch((err) => {
      ack({
        ok: false,
        error: err instanceof Error ? err.message : "Не удалось удалить лист",
      });
    });
  });

  socket.on("actor:rest", (input, callback) => {
    const ack = typeof callback === "function" ? callback : () => {};

    void (async () => {
      const parsed = parseInput(ActorRestSchema, input);
      const client = await pool.connect();

      let message = "";
      let rollTotal: number | undefined;
      let healed: number | undefined;
      let logEntry: CombatLogEntry | null = null;
      let syncedLinked = false;

      try {
        await client.query("BEGIN");
        await lockCombat(user.campaignId, client);

        const res = await client.query<{
          id: string;
          owner_id: string | null;
          name: string;
          kind: ActorKind;
          is_hidden: boolean;
          data: Partial<ActorData>;
        }>(
          `SELECT id, owner_id, name, kind, is_hidden, data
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
          const conMod = getAbilityMod(currentData.abilities.con);
          const die = currentData.hitDice?.die ?? 8;
          const expr =
            conMod === 0
              ? `1d${die}`
              : `1d${die}${conMod > 0 ? "+" : ""}${conMod}`;
          const rollResult = roll(expr);
          const spent = applyHitDieSpend(currentData, rollResult.total);

          nextData = spent.data;
          healed = spent.healed;
          rollTotal = rollResult.total;
          message = `Кость хитов (${expr}): выпало ${rollResult.total}, восстановлено ${spent.healed} HP`;

          const logSecret = row.is_hidden || row.kind !== "pc";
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

        if (parsed.kind === "long") {
          logEntry = await recordHpEdit(client, user, "Длинный отдых", row.name,
            currentData.hp, nextData.hp, row.is_hidden || row.kind !== "pc") ?? null;
        }
        await client.query(
          "UPDATE actors SET data = $2::jsonb, updated_at = now() WHERE id = $1",
          [row.id, JSON.stringify(nextData)]
        );

        // При отдыхе PC обновляем его HP в трекере и на карте
        if (row.kind === "pc") {
          const cbtUpd = await client.query(
            `UPDATE combatants cbt
             SET hp_current = $2, hp_max = $3, hp_temp = $4
             FROM combats c
             WHERE cbt.actor_id = $1 AND c.id = cbt.combat_id AND c.campaign_id = $5`,
            [
              row.id,
              nextData.hp.current,
              nextData.hp.max,
              nextData.hp.temp,
              user.campaignId,
            ]
          );
          const tokUpd = await client.query(
            `UPDATE tokens t
             SET hp_current = $2, hp_max = $3, hp_temp = $4
             FROM scenes s
             WHERE t.actor_id = $1 AND s.id = t.scene_id AND s.campaign_id = $5`,
            [
              row.id,
              nextData.hp.current,
              nextData.hp.max,
              nextData.hp.temp,
              user.campaignId,
            ]
          );
          syncedLinked = (cbtUpd.rowCount ?? 0) > 0 || (tokUpd.rowCount ?? 0) > 0;
        }

        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }

      if (logEntry) publishEvent(io, user.campaignId, logEntry);

      await broadcastActorsState(io, user.campaignId);
      if (syncedLinked) await notifySyncedViews(user.campaignId);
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
      const initExpr =
        dexMod === 0 ? "1d20" : `1d20${dexMod > 0 ? "+" : ""}${dexMod}`;
      const isHidden = parsed.isHidden ?? actor.is_hidden;

      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const combat = await lockCombat(user.campaignId, client);
        await pushCombatUndo(
          user.campaignId,
          `В бой из листа «${actor.name}» (×${count})`,
          client
        );

        let firstInsertedId: string | null = null;

        const groupInit = parsed.initiativeMode === "group" ? roll(initExpr).total : null;
        for (let i = 1; i <= count; i++) {
          const combatantName = count > 1 ? `${actor.name} ${i}` : actor.name;
          const init =
            parsed.initiativeMode === "roll"
              ? roll(initExpr).total
              : groupInit ?? parsed.initiative ?? 10;

          const inserted = await client.query<{ id: string }>(
            `INSERT INTO combatants
               (combat_id, actor_id, name, kind, initiative, hp_current, hp_max, hp_temp, ac, is_hidden)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
             RETURNING id`,
            [
              combat.id,
              parsed.actorId,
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

        if (
          combat.is_active &&
          combat.active_combatant_id === null &&
          firstInsertedId
        ) {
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
