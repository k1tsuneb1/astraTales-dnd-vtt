import type { PoolClient } from "pg";
import type { Server, Socket } from "socket.io";
import { pool } from "../db/pool";
import { applyHpChange, getHealthStatus } from "../engine/combat";
import type {
  CombatantView,
  CombatStateView,
  SimpleAck,
} from "../types/combat";
import type { ActorKind, UserRole } from "../types/dnd";
import type {
  ClientToServerEvents,
  ServerToClientEvents,
  SessionUser,
  SocketData,
} from "../types/events";
import {
  CombatAddSchema,
  CombatHpSchema,
  CombatIdSchema,
  CombatToggleActiveSchema,
  CombatToggleConditionSchema,
  CombatTurnSchema,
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

export const campaignRoom = (campaignId: string) => `campaign:${campaignId}`;
export const gmRoom = (campaignId: string) => `campaign:${campaignId}:gm`;

const MAX_UNDO_ENTRIES = 20;

type CombatRow = {
  id: string;
  round: number;
  active_combatant_id: string | null;
  is_active: boolean;
};

type CombatantRow = {
  id: string;
  actor_id: string | null;
  name: string;
  kind: ActorKind;
  initiative: number;
  hp_current: number;
  hp_max: number;
  hp_temp: number;
  ac: number | null;
  is_hidden: boolean;
  conditions: string[];
  created_at: Date;
};

type UndoInfo = {
  count: number;
  lastLabel: string | null;
};

type SnapshotCombatant = {
  id: string;
  actor_id: string | null;
  name: string;
  kind: ActorKind;
  initiative: number;
  hp_current: number;
  hp_max: number;
  hp_temp: number;
  ac: number | null;
  is_hidden: boolean;
  conditions: string[];
  created_at: string;
};

type SnapshotToken = {
  id: string;
  combatant_id: string | null;
  hp_current: number | null;
  hp_max: number | null;
  hp_temp: number;
  is_hidden: boolean;
  conditions: string[];
};

type CombatSnapshot = {
  round: number;
  activeCombatantId: string | null;
  isActive: boolean;
  combatants: SnapshotCombatant[];
  tokens: SnapshotToken[];
};

type Queryable = Pick<PoolClient, "query"> | typeof pool;

export async function ensureCombat(
  campaignId: string,
  db: Queryable = pool
): Promise<CombatRow> {
  await db.query(
    `INSERT INTO combats (campaign_id)
     VALUES ($1)
     ON CONFLICT (campaign_id) DO NOTHING`,
    [campaignId]
  );

  const res = await db.query<CombatRow>(
    `SELECT id, round, active_combatant_id, is_active
     FROM combats
     WHERE campaign_id = $1`,
    [campaignId]
  );
  return res.rows[0];
}

export async function lockCombat(
  campaignId: string,
  client: PoolClient
): Promise<CombatRow> {
  const combat = await ensureCombat(campaignId, client);
  const res = await client.query<CombatRow>(
    `SELECT id, round, active_combatant_id, is_active
     FROM combats
     WHERE id = $1
     FOR UPDATE`,
    [combat.id]
  );
  return res.rows[0];
}

async function getSortedCombatants(
  combatId: string,
  db: Queryable = pool
): Promise<CombatantRow[]> {
  const res = await db.query<CombatantRow>(
    `SELECT id, actor_id, name, kind, initiative, hp_current, hp_max, hp_temp, ac, is_hidden, conditions, created_at
     FROM combatants
     WHERE combat_id = $1
     ORDER BY initiative DESC, created_at ASC, id ASC`,
    [combatId]
  );
  return res.rows;
}

async function getUndoInfo(
  campaignId: string,
  db: Queryable = pool
): Promise<UndoInfo> {
  const res = await db.query<{ count: string; last_label: string | null }>(
    `SELECT
       COUNT(*)::text AS count,
       (SELECT label FROM combat_undo WHERE campaign_id = $1 ORDER BY id DESC LIMIT 1) AS last_label
     FROM combat_undo
     WHERE campaign_id = $1`,
    [campaignId]
  );
  const row = res.rows[0];
  return {
    count: Number(row?.count ?? 0),
    lastLabel: row?.last_label ?? null,
  };
}

// Вызывать внутри транзакции ПОСЛЕ lockCombat(...) и ДО изменения таблиц
export async function pushCombatUndo(
  campaignId: string,
  label: string,
  client: PoolClient
): Promise<void> {
  const combatRes = await client.query<CombatRow>(
    `SELECT id, round, active_combatant_id, is_active
     FROM combats
     WHERE campaign_id = $1`,
    [campaignId]
  );
  const combat = combatRes.rows[0];
  if (!combat) return;

  const combatants = await getSortedCombatants(combat.id, client);
  const tokensRes = await client.query<{
    id: string;
    combatant_id: string | null;
    hp_current: number | null;
    hp_max: number | null;
    hp_temp: number;
    is_hidden: boolean;
    conditions: string[];
  }>(
    `SELECT t.id, t.combatant_id, t.hp_current, t.hp_max, t.hp_temp, t.is_hidden, t.conditions
     FROM tokens t
     JOIN scenes s ON s.id = t.scene_id
     WHERE s.campaign_id = $1`,
    [campaignId]
  );

  const snapshot: CombatSnapshot = {
    round: combat.round,
    activeCombatantId: combat.active_combatant_id,
    isActive: combat.is_active,
    combatants: combatants.map((c) => ({
      id: c.id,
      actor_id: c.actor_id,
      name: c.name,
      kind: c.kind,
      initiative: c.initiative,
      hp_current: c.hp_current,
      hp_max: c.hp_max,
      hp_temp: c.hp_temp,
      ac: c.ac,
      is_hidden: c.is_hidden,
      conditions: Array.isArray(c.conditions) ? c.conditions : [],
      created_at: c.created_at.toISOString(),
    })),
    tokens: tokensRes.rows.map((t) => ({
      id: t.id,
      combatant_id: t.combatant_id,
      hp_current: t.hp_current,
      hp_max: t.hp_max,
      hp_temp: t.hp_temp,
      is_hidden: t.is_hidden,
      conditions: Array.isArray(t.conditions) ? t.conditions : [],
    })),
  };

  await client.query(
    `INSERT INTO combat_undo (campaign_id, label, snapshot)
     VALUES ($1, $2, $3::jsonb)`,
    [campaignId, label.slice(0, 120), JSON.stringify(snapshot)]
  );

  await client.query(
    `DELETE FROM combat_undo
     WHERE campaign_id = $1
       AND id NOT IN (
         SELECT id FROM combat_undo
         WHERE campaign_id = $1
         ORDER BY id DESC
         LIMIT $2
       )`,
    [campaignId, MAX_UNDO_ENTRIES]
  );
}

function toCombatantView(row: CombatantRow, role: UserRole): CombatantView {
  const canSeeNumbers = role === "gm" || row.kind === "pc";
  return {
    id: row.id,
    actorId: row.actor_id,
    name: row.name,
    kind: row.kind,
    initiative: row.initiative,
    hpCurrent: canSeeNumbers ? row.hp_current : null,
    hpMax: canSeeNumbers ? row.hp_max : null,
    hpTemp: canSeeNumbers ? row.hp_temp : null,
    ac: canSeeNumbers ? row.ac : null,
    healthStatus: getHealthStatus(row.hp_current, row.hp_max),
    isHidden: row.is_hidden,
    conditions: Array.isArray(row.conditions) ? row.conditions : [],
  };
}

function buildStateView(
  combat: CombatRow,
  rows: CombatantRow[],
  role: UserRole,
  undoInfo: UndoInfo
): CombatStateView {
  const visibleRows = role === "gm" ? rows : rows.filter((r) => !r.is_hidden);
  const activeIsVisible =
    combat.active_combatant_id !== null &&
    visibleRows.some((r) => r.id === combat.active_combatant_id);

  return {
    round: combat.round,
    isActive: combat.is_active,
    activeCombatantId: activeIsVisible ? combat.active_combatant_id : null,
    combatants: visibleRows.map((r) => toCombatantView(r, role)),
    canUndo: role === "gm" && undoInfo.count > 0,
    undoCount: role === "gm" ? undoInfo.count : 0,
    undoLabel: role === "gm" ? undoInfo.lastLabel : null,
  };
}

export async function sendCombatStateToSocket(
  socket: TypedSocket,
  user: SessionUser
): Promise<void> {
  const combat = await ensureCombat(user.campaignId);
  const rows = await getSortedCombatants(combat.id);
  const undoInfo =
    user.role === "gm"
      ? await getUndoInfo(user.campaignId)
      : { count: 0, lastLabel: null };
  socket.emit("combat:state", buildStateView(combat, rows, user.role, undoInfo));
}

export async function broadcastCombatState(
  io: TypedServer,
  campaignId: string
): Promise<void> {
  const combat = await ensureCombat(campaignId);
  const rows = await getSortedCombatants(combat.id);
  const undoInfo = await getUndoInfo(campaignId);

  io.to(gmRoom(campaignId)).emit(
    "combat:state",
    buildStateView(combat, rows, "gm", undoInfo)
  );
  io.to(campaignRoom(campaignId))
    .except(gmRoom(campaignId))
    .emit(
      "combat:state",
      buildStateView(combat, rows, "player", { count: 0, lastLabel: null })
    );
}

type ChangeListener = (campaignId: string) => Promise<void> | void;
let onCombatChanged: ChangeListener | null = null;
let onActorsSyncNeeded: ChangeListener | null = null;

// Подключаются в src/server/index.ts для синхронизации карты и листов без циклических импортов
export function setOnCombatChanged(listener: ChangeListener): void {
  onCombatChanged = listener;
}

export function setOnActorsSyncNeeded(listener: ChangeListener): void {
  onActorsSyncNeeded = listener;
}

async function notifyMapSync(campaignId: string): Promise<void> {
  if (onCombatChanged) await onCombatChanged(campaignId);
}

export async function notifyActorsSync(campaignId: string): Promise<void> {
  if (onActorsSyncNeeded) await onActorsSyncNeeded(campaignId);
}

function gmHandler(
  user: SessionUser,
  callback: ((ack: SimpleAck) => void) | undefined,
  fn: () => Promise<void>
) {
  const ack = typeof callback === "function" ? callback : () => {};
  if (user.role !== "gm") {
    ack({ ok: false, error: "Действие доступно только мастеру" });
    return;
  }

  void fn()
    .then(() => ack({ ok: true }))
    .catch((err) => {
      const message = err instanceof Error ? err.message : "Ошибка сервера";
      ack({ ok: false, error: message });
    });
}

export function registerCombatHandlers(
  io: TypedServer,
  socket: TypedSocket,
  user: SessionUser
): void {
  socket.on("combat:add", (input, callback) => {
    gmHandler(user, callback, async () => {
      const data = parseInput(CombatAddSchema, input);
      const ac = data.ac ?? null;
      const isHidden = data.isHidden ?? false;

      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const combat = await lockCombat(user.campaignId, client);
        await pushCombatUndo(
          user.campaignId,
          `Добавление «${data.name}»`,
          client
        );

        const inserted = await client.query<{ id: string }>(
          `INSERT INTO combatants
             (combat_id, name, kind, initiative, hp_current, hp_max, hp_temp, ac, is_hidden)
           VALUES ($1, $2, $3, $4, $5, $5, 0, $6, $7)
           RETURNING id`,
          [combat.id, data.name, data.kind, data.initiative, data.hpMax, ac, isHidden]
        );

        if (combat.is_active && combat.active_combatant_id === null) {
          await client.query(
            "UPDATE combats SET active_combatant_id = $2 WHERE id = $1",
            [combat.id, inserted.rows[0].id]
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
    });
  });

  socket.on("combat:hp", (input, callback) => {
    gmHandler(user, callback, async () => {
      const data = parseInput(CombatHpSchema, input);
      let syncedActors = false;

      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await lockCombat(user.campaignId, client);

        const res = await client.query<{
          id: string;
          actor_id: string | null;
          name: string;
          kind: ActorKind;
          hp_current: number;
          hp_max: number;
          hp_temp: number;
        }>(
          `SELECT cbt.id, cbt.actor_id, cbt.name, cbt.kind, cbt.hp_current, cbt.hp_max, cbt.hp_temp
           FROM combatants cbt
           JOIN combats c ON c.id = cbt.combat_id
           WHERE cbt.id = $1 AND c.campaign_id = $2
           FOR UPDATE OF cbt`,
          [data.combatantId, user.campaignId]
        );
        const row = res.rows[0];
        if (!row) throw new Error("Участник не найден");

        const undoLabel =
          data.action.kind === "damage"
            ? `Урон (-${data.action.amount}) — ${row.name}`
            : data.action.kind === "heal"
              ? `Лечение (+${data.action.amount}) — ${row.name}`
              : `Врем. HP (${data.action.amount}) — ${row.name}`;
        await pushCombatUndo(user.campaignId, undoLabel, client);

        const next = applyHpChange(
          row.hp_current,
          row.hp_max,
          row.hp_temp,
          data.action
        );

        await client.query(
          `UPDATE combatants
           SET hp_current = $2, hp_temp = $3
           WHERE id = $1`,
          [row.id, next.hpCurrent, next.hpTemp]
        );
        await client.query(
          `UPDATE tokens t
           SET hp_current = $2, hp_max = $3, hp_temp = $4
           FROM scenes s
           WHERE t.combatant_id = $1 AND s.id = t.scene_id AND s.campaign_id = $5`,
          [row.id, next.hpCurrent, next.hpMax, next.hpTemp, user.campaignId]
        );

        // Для PC держим HP синхронным с листом персонажа
        if (row.kind === "pc" && row.actor_id) {
          const actorUpd = await client.query(
            `UPDATE actors
             SET data = jsonb_set(
                   data,
                   '{hp}',
                   COALESCE(data->'hp', '{}'::jsonb) || jsonb_build_object(
                     'current', $2::int,
                     'temp', $3::int
                   ),
                   true
                 ),
                 updated_at = now()
             WHERE id = $1 AND campaign_id = $4 AND kind = 'pc'`,
            [row.actor_id, next.hpCurrent, next.hpTemp, user.campaignId]
          );
          if ((actorUpd.rowCount ?? 0) > 0) syncedActors = true;
        }

        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }

      await broadcastCombatState(io, user.campaignId);
      await notifyMapSync(user.campaignId);
      if (syncedActors) await notifyActorsSync(user.campaignId);
    });
  });

  socket.on("combat:toggleCondition", (input, callback) => {
    gmHandler(user, callback, async () => {
      const data = parseInput(CombatToggleConditionSchema, input);

      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await lockCombat(user.campaignId, client);

        const res = await client.query<{
          id: string;
          name: string;
          conditions: string[];
        }>(
          `SELECT cbt.id, cbt.name, cbt.conditions
           FROM combatants cbt
           JOIN combats c ON c.id = cbt.combat_id
           WHERE cbt.id = $1 AND c.campaign_id = $2
           FOR UPDATE OF cbt`,
          [data.combatantId, user.campaignId]
        );
        const row = res.rows[0];
        if (!row) throw new Error("Участник не найден");

        await pushCombatUndo(
          user.campaignId,
          `Состояние «${data.condition}» — ${row.name}`,
          client
        );

        const current = Array.isArray(row.conditions) ? row.conditions : [];
        const exists = current.includes(data.condition);
        const next = exists
          ? current.filter((c) => c !== data.condition)
          : [...current, data.condition];

        await client.query(
          "UPDATE combatants SET conditions = $2::jsonb WHERE id = $1",
          [row.id, JSON.stringify(next)]
        );
        await client.query(
          `UPDATE tokens t
           SET conditions = $2::jsonb
           FROM scenes s
           WHERE t.combatant_id = $1 AND s.id = t.scene_id AND s.campaign_id = $3`,
          [row.id, JSON.stringify(next), user.campaignId]
        );
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }

      await broadcastCombatState(io, user.campaignId);
      await notifyMapSync(user.campaignId);
    });
  });

  socket.on("combat:toggleHidden", (input, callback) => {
    gmHandler(user, callback, async () => {
      const data = parseInput(CombatIdSchema, input);

      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await lockCombat(user.campaignId, client);

        const curRes = await client.query<{ id: string; name: string }>(
          `SELECT cbt.id, cbt.name
           FROM combatants cbt
           JOIN combats c ON c.id = cbt.combat_id
           WHERE cbt.id = $1 AND c.campaign_id = $2
           FOR UPDATE OF cbt`,
          [data.combatantId, user.campaignId]
        );
        const cur = curRes.rows[0];
        if (!cur) throw new Error("Участник не найден");

        await pushCombatUndo(user.campaignId, `Видимость — ${cur.name}`, client);

        const res = await client.query<{ id: string; is_hidden: boolean }>(
          `UPDATE combatants
           SET is_hidden = NOT is_hidden
           WHERE id = $1
           RETURNING id, is_hidden`,
          [cur.id]
        );

        await client.query(
          `UPDATE tokens t
           SET is_hidden = $2
           FROM scenes s
           WHERE t.combatant_id = $1 AND s.id = t.scene_id AND s.campaign_id = $3`,
          [res.rows[0].id, res.rows[0].is_hidden, user.campaignId]
        );
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }

      await broadcastCombatState(io, user.campaignId);
      await notifyMapSync(user.campaignId);
    });
  });

  socket.on("combat:remove", (input, callback) => {
    gmHandler(user, callback, async () => {
      const data = parseInput(CombatIdSchema, input);

      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const combat = await lockCombat(user.campaignId, client);
        const rows = await getSortedCombatants(combat.id, client);
        const targetIndex = rows.findIndex((r) => r.id === data.combatantId);
        if (targetIndex === -1) throw new Error("Участник не найден");

        await pushCombatUndo(
          user.campaignId,
          `Удаление «${rows[targetIndex].name}»`,
          client
        );

        await client.query("DELETE FROM combatants WHERE id = $1", [
          data.combatantId,
        ]);

        if (combat.active_combatant_id === data.combatantId) {
          const remaining = rows.filter((r) => r.id !== data.combatantId);
          const nextId =
            remaining.length > 0
              ? remaining[targetIndex % remaining.length].id
              : null;
          await client.query(
            "UPDATE combats SET active_combatant_id = $2 WHERE id = $1",
            [combat.id, nextId]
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
      await notifyMapSync(user.campaignId);
    });
  });

  socket.on("combat:turn", (input, callback) => {
    gmHandler(user, callback, async () => {
      const data = parseInput(CombatTurnSchema, input);

      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const combat = await lockCombat(user.campaignId, client);
        const rows = await getSortedCombatants(combat.id, client);

        await pushCombatUndo(
          user.campaignId,
          data.direction === "next" ? "Ход →" : "← Ход",
          client
        );

        let nextRound = combat.round;
        let nextActiveId: string | null = null;

        if (rows.length > 0) {
          const currentIndex = rows.findIndex(
            (r) => r.id === combat.active_combatant_id
          );

          if (currentIndex === -1) {
            nextActiveId = rows[0].id;
          } else if (data.direction === "next") {
            const nextIndex = (currentIndex + 1) % rows.length;
            nextActiveId = rows[nextIndex].id;
            if (nextIndex === 0) nextRound += 1;
          } else {
            if (currentIndex === 0 && nextRound === 1) {
              nextActiveId = rows[0].id;
            } else {
              const prevIndex = (currentIndex - 1 + rows.length) % rows.length;
              nextActiveId = rows[prevIndex].id;
              if (currentIndex === 0) nextRound -= 1;
            }
          }
        }

        await client.query(
          `UPDATE combats
           SET round = $2, active_combatant_id = $3, is_active = $4
           WHERE id = $1`,
          [combat.id, nextRound, nextActiveId, rows.length > 0]
        );
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }

      await broadcastCombatState(io, user.campaignId);
    });
  });

  socket.on("combat:toggleActive", (input, callback) => {
    gmHandler(user, callback, async () => {
      const data = parseInput(CombatToggleActiveSchema, input);

      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const combat = await lockCombat(user.campaignId, client);
        const rows = await getSortedCombatants(combat.id, client);

        await pushCombatUndo(
          user.campaignId,
          data.active ? "Старт боя" : "Пауза боя",
          client
        );

        let nextActiveId = combat.active_combatant_id;
        if (data.active) {
          const stillExists =
            nextActiveId !== null && rows.some((r) => r.id === nextActiveId);
          if (!stillExists) nextActiveId = rows[0]?.id ?? null;
        }

        await client.query(
          `UPDATE combats
           SET is_active = $2, active_combatant_id = $3
           WHERE id = $1`,
          [combat.id, data.active, nextActiveId]
        );
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }

      await broadcastCombatState(io, user.campaignId);
    });
  });

  socket.on("combat:clear", (callback) => {
    gmHandler(user, callback, async () => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const combat = await lockCombat(user.campaignId, client);
        await pushCombatUndo(user.campaignId, "Очистка трекера", client);

        await client.query("DELETE FROM combatants WHERE combat_id = $1", [
          combat.id,
        ]);
        await client.query(
          `UPDATE combats
           SET round = 1, active_combatant_id = NULL, is_active = false
           WHERE id = $1`,
          [combat.id]
        );
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }

      await broadcastCombatState(io, user.campaignId);
      await notifyMapSync(user.campaignId);
    });
  });

  socket.on("combat:undo", (callback) => {
    gmHandler(user, callback, async () => {
      let syncedActors = false;

      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const combat = await lockCombat(user.campaignId, client);

        const popped = await client.query<{
          id: string;
          snapshot: CombatSnapshot;
        }>(
          `DELETE FROM combat_undo
           WHERE id = (
             SELECT id FROM combat_undo
             WHERE campaign_id = $1
             ORDER BY id DESC
             LIMIT 1
           )
           RETURNING id, snapshot`,
          [user.campaignId]
        );

        const entry = popped.rows[0];
        if (!entry) {
          throw new Error("Нет действий для отмены");
        }

        const snapshot = entry.snapshot;
        const keepIds = snapshot.combatants.map((c) => c.id);

        // 1. Удаляем участников, добавленных после снимка
        await client.query(
          `DELETE FROM combatants
           WHERE combat_id = $1
             AND NOT (id = ANY($2::uuid[]))`,
          [combat.id, keepIds]
        );

        // 2. Восстанавливаем участников со старыми UUID (защищаемся от удалённых actor_id)
        if (snapshot.combatants.length > 0) {
          await client.query(
            `INSERT INTO combatants
               (id, combat_id, actor_id, name, kind, initiative, hp_current, hp_max, hp_temp, ac, is_hidden, conditions, created_at)
             SELECT
               x.id, $1, a.id, x.name, x.kind, x.initiative, x.hp_current, x.hp_max, x.hp_temp, x.ac, x.is_hidden,
               COALESCE(x.conditions, '[]'::jsonb), x.created_at
             FROM jsonb_to_recordset($2::jsonb) AS x(
               id uuid, actor_id uuid, name text, kind text, initiative int,
               hp_current int, hp_max int, hp_temp int, ac int, is_hidden boolean,
               conditions jsonb, created_at timestamptz
             )
             LEFT JOIN actors a ON a.id = x.actor_id
             ON CONFLICT (id) DO UPDATE SET
               actor_id = EXCLUDED.actor_id,
               name = EXCLUDED.name,
               kind = EXCLUDED.kind,
               initiative = EXCLUDED.initiative,
               hp_current = EXCLUDED.hp_current,
               hp_max = EXCLUDED.hp_max,
               hp_temp = EXCLUDED.hp_temp,
               ac = EXCLUDED.ac,
               is_hidden = EXCLUDED.is_hidden,
               conditions = EXCLUDED.conditions,
               created_at = EXCLUDED.created_at`,
            [combat.id, JSON.stringify(snapshot.combatants)]
          );
        }

        // 3. Восстанавливаем состояние самого трекера боя
        const restoredActiveId =
          snapshot.activeCombatantId &&
          keepIds.includes(snapshot.activeCombatantId)
            ? snapshot.activeCombatantId
            : null;

        await client.query(
          `UPDATE combats
           SET round = $2, active_combatant_id = $3, is_active = $4
           WHERE id = $1`,
          [combat.id, Math.max(1, snapshot.round), restoredActiveId, snapshot.isActive]
        );

        // 4. Восстанавливаем привязки и состояние токенов
        if (snapshot.tokens.length > 0) {
          await client.query(
            `UPDATE tokens t
             SET combatant_id = cbt.id,
                 hp_current = x.hp_current,
                 hp_max = x.hp_max,
                 hp_temp = x.hp_temp,
                 is_hidden = x.is_hidden,
                 conditions = COALESCE(x.conditions, '[]'::jsonb)
             FROM jsonb_to_recordset($1::jsonb) AS x(
               id uuid, combatant_id uuid, hp_current int, hp_max int, hp_temp int, is_hidden boolean, conditions jsonb
             )
             LEFT JOIN combatants cbt ON cbt.id = x.combatant_id
             JOIN scenes s ON s.campaign_id = $2
             WHERE t.id = x.id AND t.scene_id = s.id`,
            [JSON.stringify(snapshot.tokens), user.campaignId]
          );
        }

        // 5. Откатываем HP у привязанных PC-листов (если оно реально отличалось)
        for (const c of snapshot.combatants) {
          if (c.kind !== "pc" || !c.actor_id) continue;
          const upd = await client.query(
            `UPDATE actors
             SET data = jsonb_set(
                   data,
                   '{hp}',
                   COALESCE(data->'hp', '{}'::jsonb) || jsonb_build_object(
                     'current', $2::int,
                     'max', $3::int,
                     'temp', $4::int
                   ),
                   true
                 ),
                 updated_at = now()
             WHERE id = $1
               AND campaign_id = $5
               AND kind = 'pc'
               AND (
                 data->'hp'->>'current' IS DISTINCT FROM $2::text
                 OR data->'hp'->>'temp' IS DISTINCT FROM $4::text
               )`,
            [c.actor_id, c.hp_current, c.hp_max, c.hp_temp, user.campaignId]
          );
          if ((upd.rowCount ?? 0) > 0) syncedActors = true;
        }

        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }

      await broadcastCombatState(io, user.campaignId);
      await notifyMapSync(user.campaignId);
      if (syncedActors) await notifyActorsSync(user.campaignId);
    });
  });
}