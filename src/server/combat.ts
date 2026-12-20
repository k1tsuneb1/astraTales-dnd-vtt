import type { PoolClient } from "pg";
import type { Server, Socket } from "socket.io";
import { pool } from "../db/pool";
import { applyHpChange, getHealthStatus } from "../engine/combat";
import type {
  CombatantView,
  CombatStateView,
  HpAction,
  SimpleAck,
} from "../types/combat";
import type { ActorKind, UserRole } from "../types/dnd";
import type {
  ClientToServerEvents,
  ServerToClientEvents,
  SessionUser,
  SocketData,
} from "../types/events";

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

// Общие хелперы комнат — импортируются и в src/server/index.ts
export const campaignRoom = (campaignId: string) => `campaign:${campaignId}`;
export const gmRoom = (campaignId: string) => `campaign:${campaignId}:gm`;

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALID_KINDS = new Set<ActorKind>(["pc", "npc", "monster"]);

type CombatRow = {
  id: string;
  round: number;
  active_combatant_id: string | null;
  is_active: boolean;
};

type CombatantRow = {
  id: string;
  name: string;
  kind: ActorKind;
  initiative: number;
  hp_current: number;
  hp_max: number;
  hp_temp: number;
  ac: number | null;
  is_hidden: boolean;
  conditions: string[];
};

type Queryable = Pick<PoolClient, "query"> | typeof pool;

// Создаём запись боя при первом обращении, если её ещё нет для этой кампании
async function ensureCombat(campaignId: string, db: Queryable = pool): Promise<CombatRow> {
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

// Единая сортировка порядка ходов (при равной инициативе — кто добавлен раньше)
async function getSortedCombatants(
  combatId: string,
  db: Queryable = pool
): Promise<CombatantRow[]> {
  const res = await db.query<CombatantRow>(
    `SELECT id, name, kind, initiative, hp_current, hp_max, hp_temp, ac, is_hidden, conditions
     FROM combatants
     WHERE combat_id = $1
     ORDER BY initiative DESC, created_at ASC, id ASC`,
    [combatId]
  );
  return res.rows;
}

// Формируем представление одного участника с учётом прав роли
function toCombatantView(row: CombatantRow, role: UserRole): CombatantView {
  const canSeeNumbers = role === "gm" || row.kind === "pc";
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    initiative: row.initiative,
    // Для игроков у NPC/монстров точные значения не уходят с сервера вообще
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
  role: UserRole
): CombatStateView {
  // Скрытых врагов полностью вырезаем из списка для игроков
  const visibleRows = role === "gm" ? rows : rows.filter((r) => !r.is_hidden);
  // Не отдаём игроку UUID скрытого участника, даже если сейчас его ход
  const activeIsVisible =
    combat.active_combatant_id !== null &&
    visibleRows.some((r) => r.id === combat.active_combatant_id);

  return {
    round: combat.round,
    isActive: combat.is_active,
    activeCombatantId: activeIsVisible ? combat.active_combatant_id : null,
    combatants: visibleRows.map((r) => toCombatantView(r, role)),
  };
}

// Отправка актуального состояния одному только что подключившемуся клиенту
export async function sendCombatStateToSocket(
  socket: TypedSocket,
  user: SessionUser
): Promise<void> {
  const combat = await ensureCombat(user.campaignId);
  const rows = await getSortedCombatants(combat.id);
  socket.emit("combat:state", buildStateView(combat, rows, user.role));
}

// Рассылка обновлённого боя всем в кампании: GM получает полную версию, игроки — урезанную.
// .except(gmRoom) нужен, потому что сокет GM состоит в обеих комнатах и иначе получил бы два пакета.
async function broadcastCombatState(
  io: TypedServer,
  campaignId: string
): Promise<void> {
  const combat = await ensureCombat(campaignId);
  const rows = await getSortedCombatants(combat.id);

  io.to(gmRoom(campaignId)).emit("combat:state", buildStateView(combat, rows, "gm"));
  io.to(campaignRoom(campaignId))
    .except(gmRoom(campaignId))
    .emit("combat:state", buildStateView(combat, rows, "player"));
}

// Обёртка для проверки роли GM, ошибок и корректного ответа через callback
function gmHandler<TInput>(
  user: SessionUser,
  callback: ((ack: SimpleAck) => void) | undefined,
  fn: (input: TInput) => Promise<void>,
  input: TInput
) {
  const ack = typeof callback === "function" ? callback : () => {};
  if (user.role !== "gm") {
    ack({ ok: false, error: "Действие доступно только мастеру" });
    return;
  }

  void fn(input)
    .then(() => ack({ ok: true }))
    .catch((err) => {
      const message = err instanceof Error ? err.message : "Ошибка сервера";
      ack({ ok: false, error: message });
    });
}

function isValidHpAction(action: unknown): action is HpAction {
  if (typeof action !== "object" || action === null) return false;
  const a = action as { kind?: unknown; amount?: unknown };
  return (
    (a.kind === "damage" || a.kind === "heal" || a.kind === "temp") &&
    typeof a.amount === "number" &&
    Number.isInteger(a.amount) &&
    a.amount >= 0 &&
    a.amount <= 9999
  );
}

// Подключаем все обработчики событий трекера на конкретный сокет
export function registerCombatHandlers(
  io: TypedServer,
  socket: TypedSocket,
  user: SessionUser
): void {
  socket.on("combat:add", (input, callback) => {
    console.log("[DEBUG] combat:add", { role: user.role, input });
    gmHandler(user, callback, async (data) => {
      const name = typeof data?.name === "string" ? data.name.trim() : "";
      if (!name || name.length > 60) {
        throw new Error("Имя должно быть от 1 до 60 символов");
      }
      if (!VALID_KINDS.has(data.kind)) {
        throw new Error("Некорректный тип участника");
      }
      if (!Number.isInteger(data.initiative) || data.initiative < -20 || data.initiative > 100) {
        throw new Error("Инициатива должна быть целым числом от -20 до 100");
      }
      if (!Number.isInteger(data.hpMax) || data.hpMax < 1 || data.hpMax > 9999) {
        throw new Error("Max HP должен быть от 1 до 9999");
      }
      const ac =
        data.ac === null || data.ac === undefined ? null : Number(data.ac);
      if (ac !== null && (!Number.isInteger(ac) || ac < 0 || ac > 99)) {
        throw new Error("AC должен быть целым числом от 0 до 99");
      }

      const combat = await ensureCombat(user.campaignId);
      const isHidden = data.isHidden === true;

      const inserted = await pool.query<{ id: string }>(
        `INSERT INTO combatants
           (combat_id, name, kind, initiative, hp_current, hp_max, hp_temp, ac, is_hidden)
         VALUES ($1, $2, $3, $4, $5, $5, 0, $6, $7)
         RETURNING id`,
        [combat.id, name, data.kind, data.initiative, data.hpMax, ac, isHidden]
      );

      // Если бой уже идёт, а активный участник ещё не выбран — ставим ход на нового
      if (combat.is_active && combat.active_combatant_id === null) {
        await pool.query(
          "UPDATE combats SET active_combatant_id = $2 WHERE id = $1",
          [combat.id, inserted.rows[0].id]
        );
      }

      await broadcastCombatState(io, user.campaignId);
    }, input);
  });

  socket.on("combat:hp", (input, callback) => {
    gmHandler(user, callback, async (data) => {
      if (!data?.combatantId || !UUID_RE.test(data.combatantId)) {
        throw new Error("Некорректный ID участника");
      }
      if (!isValidHpAction(data.action)) {
        throw new Error("Некорректное изменение HP");
      }

      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        // JOIN + проверка campaign_id защищает от изменения чужой кампании по UUID.
        // FOR UPDATE блокирует строку на время расчёта, чтобы два быстрых клика не перетёрли друг друга.
        const res = await client.query<{
          id: string;
          hp_current: number;
          hp_max: number;
          hp_temp: number;
        }>(
          `SELECT cbt.id, cbt.hp_current, cbt.hp_max, cbt.hp_temp
           FROM combatants cbt
           JOIN combats c ON c.id = cbt.combat_id
           WHERE cbt.id = $1 AND c.campaign_id = $2
           FOR UPDATE OF cbt`,
          [data.combatantId, user.campaignId]
        );
        const row = res.rows[0];
        if (!row) throw new Error("Участник не найден");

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
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }

      await broadcastCombatState(io, user.campaignId);
    }, input);
  });

  socket.on("combat:toggleCondition", (input, callback) => {
    gmHandler(user, callback, async (data) => {
      if (!data?.combatantId || !UUID_RE.test(data.combatantId)) {
        throw new Error("Некорректный ID участника");
      }
      const condition =
        typeof data.condition === "string" ? data.condition.trim() : "";
      if (!condition || condition.length > 40) {
        throw new Error("Некорректное состояние");
      }

      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const res = await client.query<{ id: string; conditions: string[] }>(
          `SELECT cbt.id, cbt.conditions
           FROM combatants cbt
           JOIN combats c ON c.id = cbt.combat_id
           WHERE cbt.id = $1 AND c.campaign_id = $2
           FOR UPDATE OF cbt`,
          [data.combatantId, user.campaignId]
        );
        const row = res.rows[0];
        if (!row) throw new Error("Участник не найден");

        const current = Array.isArray(row.conditions) ? row.conditions : [];
        const exists = current.includes(condition);
        const next = exists
          ? current.filter((c) => c !== condition)
          : [...current, condition];

        await client.query(
          "UPDATE combatants SET conditions = $2::jsonb WHERE id = $1",
          [row.id, JSON.stringify(next)]
        );
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }

      await broadcastCombatState(io, user.campaignId);
    }, input);
  });

  socket.on("combat:toggleHidden", (input, callback) => {
    gmHandler(user, callback, async (data) => {
      if (!data?.combatantId || !UUID_RE.test(data.combatantId)) {
        throw new Error("Некорректный ID участника");
      }
      const res = await pool.query(
        `UPDATE combatants cbt
         SET is_hidden = NOT cbt.is_hidden
         FROM combats c
         WHERE cbt.id = $1 AND c.id = cbt.combat_id AND c.campaign_id = $2`,
        [data.combatantId, user.campaignId]
      );
      if (res.rowCount === 0) throw new Error("Участник не найден");

      await broadcastCombatState(io, user.campaignId);
    }, input);
  });

  socket.on("combat:remove", (input, callback) => {
    gmHandler(user, callback, async (data) => {
      if (!data?.combatantId || !UUID_RE.test(data.combatantId)) {
        throw new Error("Некорректный ID участника");
      }

      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const combat = await ensureCombat(user.campaignId, client);
        await client.query("SELECT id FROM combats WHERE id = $1 FOR UPDATE", [
          combat.id,
        ]);
        const rows = await getSortedCombatants(combat.id, client);
        const targetIndex = rows.findIndex((r) => r.id === data.combatantId);
        if (targetIndex === -1) throw new Error("Участник не найден");

        await client.query("DELETE FROM combatants WHERE id = $1", [
          data.combatantId,
        ]);

        // Если удалили того, чей сейчас ход — аккуратно передаём ход следующему по списку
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
    }, input);
  });

  socket.on("combat:turn", (input, callback) => {
    gmHandler(user, callback, async (data) => {
      if (data?.direction !== "next" && data?.direction !== "prev") {
        throw new Error("Некорректное направление хода");
      }

      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const combat = await ensureCombat(user.campaignId, client);
        await client.query("SELECT id FROM combats WHERE id = $1 FOR UPDATE", [
          combat.id,
        ]);
        const rows = await getSortedCombatants(combat.id, client);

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
            // Замкнули круг обратно на первого — начался следующий раунд
            if (nextIndex === 0) nextRound += 1;
          } else {
            // На самом первом ходу 1-го раунда назад не уходим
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
    }, input);
  });

  socket.on("combat:toggleActive", (input, callback) => {
    gmHandler(user, callback, async (data) => {
      const combat = await ensureCombat(user.campaignId);
      const rows = await getSortedCombatants(combat.id);
      const active = data?.active === true;

      let nextActiveId = combat.active_combatant_id;
      if (active) {
        const stillExists =
          nextActiveId !== null && rows.some((r) => r.id === nextActiveId);
        if (!stillExists) nextActiveId = rows[0]?.id ?? null;
      }

      await pool.query(
        `UPDATE combats
         SET is_active = $2, active_combatant_id = $3
         WHERE id = $1`,
        [combat.id, active, nextActiveId]
      );
      await broadcastCombatState(io, user.campaignId);
    }, input);
  });

  socket.on("combat:clear", (callback) => {
    gmHandler(user, callback, async () => {
      const combat = await ensureCombat(user.campaignId);
      await pool.query("DELETE FROM combatants WHERE combat_id = $1", [
        combat.id,
      ]);
      await pool.query(
        `UPDATE combats
         SET round = 1, active_combatant_id = NULL, is_active = false
         WHERE id = $1`,
        [combat.id]
      );
      await broadcastCombatState(io, user.campaignId);
    }, undefined);
  });
}