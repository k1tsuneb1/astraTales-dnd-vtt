import { randomUUID } from "node:crypto";
import type { Server, Socket } from "socket.io";
import { pool } from "../db/pool";
import { normalizeActorData } from "../engine/actor";
import type { ActorData, ActorKind } from "../types/dnd";
import type {
  ClientToServerEvents,
  CombatLogEntry,
  ServerToClientEvents,
  SessionUser,
  SocketData,
} from "../types/events";
import type { MapStateView, PlacedTemplate, SceneView, TokenView, TemplateDraft } from "../types/map";
import {
  broadcastCombatState,
  campaignRoom,
  lockCombat,
  notifyActorsSync,
  pushCombatUndo,
  publishEvent,
  recordHpEdit,
  saveUndo,
} from "./combat";
import {
  MapPingSchema,
  parseInput,
  SceneFogSchema,
  SceneIdSchema,
  SceneSaveSchema,
  TemplateChangeSchema,
  TokenCreateSchema,
  TokenIdSchema,
  TokenLinkCombatantSchema,
  TokenMoveSchema,
  TokenToCombatSchema,
  TokenUpdateSchema,
} from "./schemas";
import { roll } from "../engine/dice";
import { getAbilityMod } from "../types/dnd";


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

type SceneRow = {
  id: string;
  campaign_id: string;
  name: string;
  width_cells: number;
  height_cells: number;
  grid_px: number;
  grid_offset_x: number;
  grid_offset_y: number;
  grid_opacity: number;
  background_url: string | null;
  templates: PlacedTemplate[];
  fog_data: string[];
  is_active: boolean;
  created_at: Date;
};

type TokenRow = {
  id: string;
  scene_id: string;
  actor_id: string | null;
  actor_owner_id: string | null;
  movement_enabled: boolean;
  actor_kind: ActorKind | null;
  name: string;
  x: number;
  y: number;
  size_cells: number;
  hp_current: number | null;
  hp_max: number | null;
  hp_temp: number;
  is_hidden: boolean;
  conditions: string[];
  color: string;
  image_url: string | null;
  combatant_id: string | null;
  combatant_kind: ActorKind | null;
  has_sheet: boolean;
};

const KIND_COLOR: Record<ActorKind, string> = {
  pc: "#4ade80",
  npc: "#f59e0b",
  monster: "#ef4444",
};

type Footprint = { x: number; y: number; size_cells: number };

function nearestFreeCell(source: Footprint & { width_cells: number; height_cells: number }, tokens: Footprint[]) {
  const { width_cells: width, height_cells: height, size_cells: size } = source;
  const occupied = new Set<number>();
  for (const token of tokens) {
    for (let dy = 0; dy < token.size_cells; dy++)
      for (let dx = 0; dx < token.size_cells; dx++)
        occupied.add((token.y + dy) * width + token.x + dx);
  }
  let best: { x: number; y: number } | null = null;
  let distance = Infinity;
  for (let y = 0; y <= height - size; y++) {
    nextCell: for (let x = 0; x <= width - size; x++) {
      const d = (x - source.x) ** 2 + (y - source.y) ** 2;
      if (d >= distance) continue;
      for (let dy = 0; dy < size; dy++)
        for (let dx = 0; dx < size; dx++)
          if (occupied.has((y + dy) * width + x + dx)) continue nextCell;
      best = { x, y };
      distance = d;
    }
  }
  return best;
}

function clampCoord(val: number, maxExclusive: number, size: number): number {
  return Math.max(0, Math.min(Math.max(0, maxExclusive - size), val));
}

export function appendTemplate(
  scene: Pick<SceneRow, "templates" | "width_cells" | "height_cells">, tpl: TemplateDraft, ownerId: string
) {
  if (tpl.x1 < 0 || tpl.y1 < 0 || tpl.x1 > scene.width_cells || tpl.y1 > scene.height_cells) {
    throw new Error("Начало шаблона должно лежать на карте");
  }
  if (scene.templates.length >= 64) throw new Error("На сцене уже 64 шаблона");
  scene.templates.push({ ...tpl, id: randomUUID(), ownerId });
}

function toSceneView(row: SceneRow): SceneView {
  return {
    id: row.id,
    campaignId: row.campaign_id,
    name: row.name,
    widthCells: row.width_cells,
    heightCells: row.height_cells,
    gridPx: row.grid_px,
    gridOffsetX: row.grid_offset_x,
    gridOffsetY: row.grid_offset_y,
    gridOpacity: row.grid_opacity,
    backgroundUrl: row.background_url,
    templates: row.templates,
    fogCells: Array.isArray(row.fog_data) ? row.fog_data : [],
    isActive: row.is_active,
    createdAt: row.created_at.toISOString(),
  };
}

// Проверяем, что ВСЕ клетки, которые занимает токен (1x1..4x4), закрыты туманом
export function isTokenCoveredByFog(
  x: number,
  y: number,
  sizeCells: number,
  fogSet: Set<string>
): boolean {
  for (let dx = 0; dx < sizeCells; dx++) {
    for (let dy = 0; dy < sizeCells; dy++) {
      if (!fogSet.has(`${x + dx},${y + dy}`)) return false;
    }
  }
  return true;
}

async function fetchCampaignScenes(campaignId: string): Promise<SceneRow[]> {
  const res = await pool.query<SceneRow>(
    `SELECT id, campaign_id, name, width_cells, height_cells, grid_px, grid_offset_x, grid_offset_y, grid_opacity,
            background_url, fog_data, templates, is_active, created_at
     FROM scenes
     WHERE campaign_id = $1
     ORDER BY created_at ASC`,
    [campaignId]
  );
  return res.rows;
}

async function fetchSceneTokens(sceneId: string): Promise<TokenRow[]> {
  const res = await pool.query<TokenRow>(
    `SELECT t.id, t.scene_id, t.actor_id,
            a.owner_id AS actor_owner_id, a.kind AS actor_kind,
            t.combatant_id, cbt.kind AS combatant_kind,
            COALESCE(cbt.actor_id, t.actor_id) IS NOT NULL AS has_sheet,
            COALESCE(c.is_active, false) AS movement_enabled,
            t.name, t.x, t.y, t.size_cells,
            t.hp_current, t.hp_max, t.hp_temp,
            t.is_hidden, t.conditions, t.color, t.image_url
     FROM tokens t
     JOIN scenes s ON s.id = t.scene_id
     LEFT JOIN combats c ON c.campaign_id = s.campaign_id
     LEFT JOIN actors a ON a.id = t.actor_id
     LEFT JOIN combatants cbt ON cbt.id = t.combatant_id
     WHERE t.scene_id = $1
     ORDER BY t.name ASC, t.id ASC`,
    [sceneId]
  );
  return res.rows;
}

function buildMapStateForUser(
  scenes: SceneRow[],
  activeTokens: TokenRow[],
  user: SessionUser
): MapStateView {
  const activeScene = scenes.find((s) => s.is_active) ?? null;
  // Не светим игрокам названия будущих сцен вроде «Логово Босса»
  const visibleScenes =
    user.role === "gm" ? scenes : activeScene ? [activeScene] : [];

  const fogSet = new Set<string>(
    Array.isArray(activeScene?.fog_data) ? activeScene.fog_data : []
  );

  const tokens: TokenView[] = [];
  for (const t of activeTokens) {
    const isOwner = t.actor_owner_id !== null && t.actor_owner_id === user.id;

    if (user.role !== "gm") {
      if (t.is_hidden) continue;
      // Токены, полностью скрытые под туманом войны, не отправляем игрокам (кроме их собственных)
      if (!isOwner && isTokenCoveredByFog(t.x, t.y, t.size_cells, fogSet)) {
        continue;
      }
    }

    const canSeeNumbers =
      user.role === "gm" ||
      isOwner ||
      t.actor_kind === "pc" ||
      t.combatant_kind === "pc";

    tokens.push({
      hasSheet: t.has_sheet,
      id: t.id,
      sceneId: t.scene_id,
      actorId: t.actor_id,
      name: t.name,
      x: t.x,
      y: t.y,
      sizeCells: t.size_cells,
      hpCurrent: canSeeNumbers ? t.hp_current : null,
      hpMax: canSeeNumbers ? t.hp_max : null,
      hpTemp: canSeeNumbers ? t.hp_temp : null,
      isHidden: t.is_hidden,
      conditions: Array.isArray(t.conditions) ? t.conditions : [],
      color: t.color,
      imageUrl: t.image_url,
      canMove: user.role === "gm" || (isOwner && t.movement_enabled),
      combatantId: t.combatant_id,
    });
  }

  return {
    scenes: visibleScenes.map(toSceneView),
    activeSceneId: activeScene?.id ?? null,
    tokens,
  };
}

export async function sendMapStateToSocket(
  socket: TypedSocket,
  user: SessionUser
): Promise<void> {
  const scenes = await fetchCampaignScenes(user.campaignId);
  const active = scenes.find((s) => s.is_active);
  const tokens = active ? await fetchSceneTokens(active.id) : [];
  socket.emit("map:state", buildMapStateForUser(scenes, tokens, user));
}

// Через fetchSockets() каждый сокет получает персонально отфильтрованное состояние
export async function broadcastMapState(
  io: TypedServer,
  campaignId: string
): Promise<void> {
  const scenes = await fetchCampaignScenes(campaignId);
  const active = scenes.find((s) => s.is_active);
  const tokens = active ? await fetchSceneTokens(active.id) : [];
  const sockets = await io.in(campaignRoom(campaignId)).fetchSockets();

  for (const s of sockets) {
    if (!s.data.user) continue;
    s.emit("map:state", buildMapStateForUser(scenes, tokens, s.data.user));
  }
}

export function registerMapHandlers(
  io: TypedServer,
  socket: TypedSocket,
  user: SessionUser
): void {
  // Сервер выдаёт ID и фиксирует автора. Удаляем только перечисленные шаблоны,
  // чтобы при одновременных действиях не стереть чужое новое заклинание.
  socket.on("scene:templates", (input, callback) => {
    const ack = typeof callback === "function" ? callback : () => {};
    void (async () => {
      const change = parseInput(TemplateChangeSchema, input);
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const { rows } = await client.query<Pick<SceneRow, "templates" | "width_cells" | "height_cells">>(
          `SELECT templates, width_cells, height_cells FROM scenes
           WHERE id = $1 AND campaign_id = $2 AND is_active FOR UPDATE`,
          [change.sceneId, user.campaignId]
        );
        const scene = rows[0];
        if (!scene) throw new Error("Сцена уже не активна");
        let templates = scene.templates;
        if (change.action === "add") {
          appendTemplate(scene, change.template, user.id);
        } else {
          const ids = new Set(change.ids);
          if (user.role !== "gm" && templates.some(t => ids.has(t.id) && t.ownerId !== user.id)) {
            throw new Error("Можно убрать только свои шаблоны");
          }
          templates = templates.filter(t => !ids.has(t.id));
        }
        await client.query("UPDATE scenes SET templates = $2 WHERE id = $1",
          [change.sceneId, JSON.stringify(templates)]);
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }
      await broadcastMapState(io, user.campaignId);
      ack({ ok: true });
    })().catch(err => ack({ ok: false, error: err.message }));
  });

  // Создание или редактирование сцены (только GM)
  socket.on("scene:save", (input, callback) => {
    const ack = typeof callback === "function" ? callback : () => {};
    void (async () => {
      if (user.role !== "gm") throw new Error("Управлять сценами может только мастер");
      const data = parseInput(SceneSaveSchema, input);
      const bgUrl = data.backgroundUrl ? data.backgroundUrl : null;

      const client = await pool.connect();
      let sceneId = "";
      try {
        await client.query("BEGIN");

        if (!data.id) {
          const countRes = await client.query<{ count: string }>(
            "SELECT count(*) FROM scenes WHERE campaign_id = $1",
            [user.campaignId]
          );
          const shouldActivate =
            data.setActive === true || Number(countRes.rows[0].count) === 0;

          if (shouldActivate) {
            await client.query(
              "UPDATE scenes SET is_active = false WHERE campaign_id = $1",
              [user.campaignId]
            );
          }

          const inserted = await client.query<{ id: string }>(
            `INSERT INTO scenes (campaign_id, name, width_cells, height_cells, grid_px, background_url, is_active,
                grid_offset_x, grid_offset_y, grid_opacity)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
             RETURNING id`,
            [
              user.campaignId,
              data.name,
              data.widthCells,
              data.heightCells,
              data.gridPx,
              bgUrl,
              shouldActivate,
              data.gridOffsetX ?? 0, data.gridOffsetY ?? 0, data.gridOpacity ?? 22,
            ]
          );
          sceneId = inserted.rows[0].id;
        } else {
          if (data.setActive === true) {
            await client.query(
              "UPDATE scenes SET is_active = false WHERE campaign_id = $1",
              [user.campaignId]
            );
          }

          const updated = await client.query<{ id: string }>(
            `UPDATE scenes
             SET name = $3,
                 width_cells = $4,
                 height_cells = $5,
                 grid_px = $6,
                 background_url = $7,
                 grid_offset_x = COALESCE($9, grid_offset_x),
                 grid_offset_y = COALESCE($10, grid_offset_y),
                 grid_opacity = COALESCE($11, grid_opacity),
                 is_active = CASE WHEN $8::boolean THEN true ELSE is_active END
             WHERE id = $1 AND campaign_id = $2
             RETURNING id`,
            [
              data.id,
              user.campaignId,
              data.name,
              data.widthCells,
              data.heightCells,
              data.gridPx,
              bgUrl,
              data.setActive === true,
              data.gridOffsetX, data.gridOffsetY, data.gridOpacity,
            ]
          );
          if (updated.rowCount === 0) throw new Error("Сцена не найдена");
          sceneId = updated.rows[0].id;
        }

        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }

      await broadcastMapState(io, user.campaignId);
      ack({ ok: true, id: sceneId });
    })().catch((err) => {
      ack({ ok: false, error: err instanceof Error ? err.message : "Ошибка сохранения сцены" });
    });
  });

  // Переключение активной сцены (только GM)
  socket.on("scene:activate", (input, callback) => {
    const ack = typeof callback === "function" ? callback : () => {};
    void (async () => {
      if (user.role !== "gm") throw new Error("Только мастер может менять сцену");
      const { sceneId } = parseInput(SceneIdSchema, input);

      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const exists = await client.query(
          "SELECT id FROM scenes WHERE id = $1 AND campaign_id = $2",
          [sceneId, user.campaignId]
        );
        if (exists.rowCount === 0) throw new Error("Сцена не найдена");

        await client.query(
          "UPDATE scenes SET is_active = false WHERE campaign_id = $1",
          [user.campaignId]
        );
        await client.query("UPDATE scenes SET is_active = true WHERE id = $1", [
          sceneId,
        ]);
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }

      await broadcastMapState(io, user.campaignId);
      ack({ ok: true });
    })().catch((err) => {
      ack({ ok: false, error: err instanceof Error ? err.message : "Ошибка переключения сцены" });
    });
  });

  // Удаление сцены (токены удалятся каскадом)
  socket.on("scene:delete", (input, callback) => {
    const ack = typeof callback === "function" ? callback : () => {};
    void (async () => {
      if (user.role !== "gm") throw new Error("Только мастер может удалять сцены");
      const { sceneId } = parseInput(SceneIdSchema, input);

      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const del = await client.query<{ is_active: boolean }>(
          "DELETE FROM scenes WHERE id = $1 AND campaign_id = $2 RETURNING is_active",
          [sceneId, user.campaignId]
        );
        if (del.rowCount === 0) throw new Error("Сцена не найдена");

        // Если удалили активную — делаем активной первую оставшуюся
        if (del.rows[0].is_active) {
          await client.query(
            `UPDATE scenes SET is_active = true
             WHERE id = (
               SELECT id FROM scenes WHERE campaign_id = $1 ORDER BY created_at ASC LIMIT 1
             )`,
            [user.campaignId]
          );
        }
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }

      await broadcastMapState(io, user.campaignId);
      ack({ ok: true });
    })().catch((err) => {
      ack({ ok: false, error: err instanceof Error ? err.message : "Ошибка удаления сцены" });
    });
  });

  // Редактирование тумана войны в транзакции (FOR UPDATE защищает от гонки мазков кисти)
  socket.on("scene:fog", (input, callback) => {
    const ack = typeof callback === "function" ? callback : () => {};
    void (async () => {
      if (user.role !== "gm") throw new Error("Только мастер управляет туманом");
      const data = parseInput(SceneFogSchema, input);

      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const res = await client.query<{
          width_cells: number;
          height_cells: number;
          fog_data: string[];
        }>(
          `SELECT width_cells, height_cells, fog_data
           FROM scenes
           WHERE id = $1 AND campaign_id = $2
           FOR UPDATE`,
          [data.sceneId, user.campaignId]
        );
        const row = res.rows[0];
        if (!row) throw new Error("Сцена не найдена");

        let nextSet = new Set<string>(Array.isArray(row.fog_data) ? row.fog_data : []);

        if (data.mode === "clear") {
          nextSet = new Set();
        } else if (data.mode === "fill") {
          nextSet = new Set();
          for (let x = 0; x < row.width_cells; x++) {
            for (let y = 0; y < row.height_cells; y++) {
              nextSet.add(`${x},${y}`);
            }
          }
        } else if (data.mode === "add") {
          for (const key of data.cells ?? []) {
            const [xs, ys] = key.split(",");
            const x = Number(xs);
            const y = Number(ys);
            if (x >= 0 && x < row.width_cells && y >= 0 && y < row.height_cells) {
              nextSet.add(`${x},${y}`);
            }
          }
        } else if (data.mode === "remove") {
          for (const key of data.cells ?? []) {
            nextSet.delete(key);
          }
        }

        await client.query(
          "UPDATE scenes SET fog_data = $2::jsonb WHERE id = $1",
          [data.sceneId, JSON.stringify([...nextSet])]
        );
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }

      await broadcastMapState(io, user.campaignId);
      ack({ ok: true });
    })().catch((err) => {
      ack({ ok: false, error: err instanceof Error ? err.message : "Ошибка обновления тумана" });
    });
  });

  // Добавление токена (только GM; может ссылаться на лист персонажа)
  socket.on("token:create", (input, callback) => {
    const ack = typeof callback === "function" ? callback : () => {};
    void (async () => {
      if (user.role !== "gm") throw new Error("Добавлять токены может только мастер");
      const data = parseInput(TokenCreateSchema, input);

      const sceneRes = await pool.query<{ width_cells: number; height_cells: number }>(
        "SELECT width_cells, height_cells FROM scenes WHERE id = $1 AND campaign_id = $2",
        [data.sceneId, user.campaignId]
      );
      const scene = sceneRes.rows[0];
      if (!scene) throw new Error("Сцена не найдена");

      let name = data.name;
      let hpCurrent = data.hpCurrent ?? null;
      let hpMax = data.hpMax ?? null;
      let hpTemp = 0;
      let color = data.color ?? "#ef4444";
      let imageUrl = data.imageUrl ? data.imageUrl : null;
      let isHidden = data.isHidden ?? false;

      if (data.actorId) {
        const actorRes = await pool.query<{
          name: string;
          kind: ActorKind;
          is_hidden: boolean;
          data: Partial<ActorData>;
        }>(
          "SELECT name, kind, is_hidden, data FROM actors WHERE id = $1 AND campaign_id = $2",
          [data.actorId, user.campaignId]
        );
        const actor = actorRes.rows[0];
        if (!actor) throw new Error("Связанный лист не найден");

        const normalized = normalizeActorData(actor.data);
        name = data.name || actor.name;
        hpCurrent = data.hpCurrent ?? normalized.hp.current;
        hpMax = data.hpMax ?? normalized.hp.max;
        hpTemp = normalized.hp.temp;
        color = data.color ?? KIND_COLOR[actor.kind];
        imageUrl = data.imageUrl ?? (normalized.portraitUrl || null);
        isHidden = data.isHidden ?? actor.is_hidden;
      }

      const sizeCells = data.sizeCells ?? 1;
      const x = clampCoord(data.x, scene.width_cells, sizeCells);
      const y = clampCoord(data.y, scene.height_cells, sizeCells);

      const inserted = await pool.query<{ id: string }>(
        `INSERT INTO tokens
           (scene_id, actor_id, name, x, y, size_cells, hp_current, hp_max, hp_temp, is_hidden, color, image_url)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
         RETURNING id`,
        [
          data.sceneId,
          data.actorId ?? null,
          name,
          x,
          y,
          sizeCells,
          hpCurrent,
          hpMax,
          hpTemp,
          isHidden,
          color,
          imageUrl,
        ]
      );

      await broadcastMapState(io, user.campaignId);
      ack({ ok: true, id: inserted.rows[0].id });
    })().catch((err) => {
      ack({ ok: false, error: err instanceof Error ? err.message : "Ошибка создания токена" });
    });
  });

  // Перемещение токена (GM — любой, игрок — только привязанный к его персонажу)
  socket.on("token:move", (input, callback) => {
    const ack = typeof callback === "function" ? callback : () => {};
    void (async () => {
      const data = parseInput(TokenMoveSchema, input);

      const client = await pool.connect();
      let moved = false;
      try {
        await client.query("BEGIN");
        const combat = await lockCombat(user.campaignId, client);
        if (user.role !== "gm" && !combat.is_active) {
          throw new Error("На паузе перемещать токены может только мастер");
        }
        const res = await client.query<{
          name: string;
          x: number;
          y: number;
          size_cells: number;
          width_cells: number;
          height_cells: number;
          actor_owner_id: string | null;
          is_active: boolean;
          is_hidden: boolean;
        }>(
          `SELECT t.name, t.x, t.y, t.size_cells, t.is_hidden,
                  s.width_cells, s.height_cells, s.is_active, a.owner_id AS actor_owner_id
           FROM tokens t
           JOIN scenes s ON s.id = t.scene_id
           LEFT JOIN actors a ON a.id = t.actor_id
           WHERE t.id = $1 AND s.campaign_id = $2
           FOR UPDATE OF t, s`,
          [data.tokenId, user.campaignId]
        );
        const row = res.rows[0];
        if (!row || (user.role !== "gm" &&
            (!row.is_active || row.is_hidden || row.actor_owner_id !== user.id))) {
          throw new Error("Нет прав на перемещение этого токена");
        }
        const x = clampCoord(data.x, row.width_cells, row.size_cells);
        const y = clampCoord(data.y, row.height_cells, row.size_cells);
        moved = x !== row.x || y !== row.y;
        if (moved) {
          await saveUndo(user.campaignId, `Перемещение — ${row.name}`, {
            move: { tokenId: data.tokenId, x: row.x, y: row.y },
          }, client);
          await client.query("UPDATE tokens SET x = $2, y = $3 WHERE id = $1", [
            data.tokenId, x, y,
          ]);
        }
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }
      if (moved) {
        await broadcastMapState(io, user.campaignId);
        await broadcastCombatState(io, user.campaignId);
      }
      ack({ ok: true });
    })().catch((err) => {
      ack({ ok: false, error: err instanceof Error ? err.message : "Ошибка перемещения" });
    });
  });

  // Изменение свойств токена (только GM)
  socket.on("token:update", (input, callback) => {
    const ack = typeof callback === "function" ? callback : () => {};
    void (async () => {
      if (user.role !== "gm") throw new Error("Редактировать токены может только мастер");
      const data = parseInput(TokenUpdateSchema, input);
      let syncedCombat = false;
      let hpEvent: CombatLogEntry | undefined;
      let syncedActors = false;
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const touchesCombat =
          data.isHidden !== undefined ||
          data.hpCurrent !== undefined ||
          data.hpMax !== undefined;
        if (touchesCombat) {
          await lockCombat(user.campaignId, client);
        }
        const existingRes = await client.query<{
          id: string;
          actor_id: string | null;
          actor_kind: ActorKind | null;
          actor_hp: ActorData["hp"] | null;
          combatant_kind: ActorKind | null;
          hp_temp: number;
          combatant_id: string | null;
          x: number;
          y: number;
          size_cells: number;
          width_cells: number;
          height_cells: number;
          name: string;
          color: string;
          is_hidden: boolean;
          image_url: string | null;
          hp_current: number | null;
          hp_max: number | null;
        }>(
          `SELECT t.id, t.actor_id, a.kind AS actor_kind, a.data->'hp' AS actor_hp,
                  cbt.kind AS combatant_kind, t.hp_temp, t.combatant_id,
                  t.x, t.y, t.size_cells, t.name, t.color,
                  t.is_hidden, t.image_url, t.hp_current, t.hp_max,
                  s.width_cells, s.height_cells
           FROM tokens t
           JOIN scenes s ON s.id = t.scene_id
           LEFT JOIN actors a ON a.id = t.actor_id
           LEFT JOIN combatants cbt ON cbt.id = t.combatant_id
           WHERE t.id = $1 AND s.campaign_id = $2
           FOR UPDATE OF t`,
          [data.tokenId, user.campaignId]
        );
        const cur = existingRes.rows[0];
        if (!cur) throw new Error("Токен не найден");

        const nextSize = data.sizeCells ?? cur.size_cells;
        const nextX = clampCoord(cur.x, cur.width_cells, nextSize);
        const nextY = clampCoord(cur.y, cur.height_cells, nextSize);
        const nextHidden = data.isHidden ?? cur.is_hidden;
        const changesHp = data.hpCurrent !== undefined || data.hpMax !== undefined;
        const requestedHp = data.hpCurrent !== undefined ? data.hpCurrent : cur.hp_current;
        const nextHpMax = data.hpMax !== undefined ? data.hpMax : cur.hp_max;
        const nextHpCurrent = changesHp && requestedHp !== null && nextHpMax !== null
          ? Math.min(requestedHp, nextHpMax) : requestedHp;
        if (changesHp) {
          if (nextHpCurrent === null || nextHpMax === null) {
            throw new Error("Укажи текущее и максимальное HP");
          }
          const publicPc = (cur.actor_kind === "pc" || cur.combatant_kind === "pc") &&
            (!cur.actor_kind || cur.actor_kind === "pc") &&
            (!cur.combatant_kind || cur.combatant_kind === "pc");
          hpEvent = await recordHpEdit(client, user, "Карта", cur.name,
            { current: cur.hp_current, max: cur.hp_max, temp: cur.hp_temp },
            { current: nextHpCurrent, max: nextHpMax, temp: cur.hp_temp },
            cur.is_hidden || nextHidden || !publicPc);
        }
        if (hpEvent || (cur.combatant_id && nextHidden !== cur.is_hidden)) {
          const linked = hpEvent && cur.actor_id && cur.actor_kind === "pc" && cur.actor_hp
            ? { actorId: cur.actor_id, hp: cur.actor_hp } : undefined;
          await pushCombatUndo(user.campaignId, `Правка токена «${cur.name}»`, client, undefined, linked);
        }
        await client.query(
          `UPDATE tokens
           SET name = $2, size_cells = $3, x = $4, y = $5, color = $6,
               is_hidden = $7, image_url = $8, hp_current = $9, hp_max = $10
           WHERE id = $1`,
          [
            cur.id,
            data.name ?? cur.name,
            nextSize,
            nextX,
            nextY,
            data.color ?? cur.color,
            nextHidden,
            data.imageUrl !== undefined ? data.imageUrl || null : cur.image_url,
            nextHpCurrent,
            nextHpMax,
          ]
        );

        // Если токен привязан к трекеру боя — синхронизируем скрытность и HP обратно
        if (cur.combatant_id) {
          if (data.isHidden !== undefined) {
            await client.query(
              `UPDATE combatants cbt
               SET is_hidden = $2
               FROM combats c
               WHERE cbt.id = $1 AND c.id = cbt.combat_id AND c.campaign_id = $3`,
              [cur.combatant_id, nextHidden, user.campaignId]
            );
            syncedCombat = true;
          }
          if (
            hpEvent &&
            nextHpCurrent !== null &&
            nextHpMax !== null
          ) {
            await client.query(
              `UPDATE combatants cbt
               SET hp_current = $2, hp_max = $3
               FROM combats c
               WHERE cbt.id = $1 AND c.id = cbt.combat_id AND c.campaign_id = $4`,
              [cur.combatant_id, nextHpCurrent, nextHpMax, user.campaignId]
            );
            await client.query(
              `UPDATE tokens SET hp_current = $2, hp_max = $3 WHERE combatant_id = $1`,
              [cur.combatant_id, nextHpCurrent, nextHpMax]
            );
            syncedCombat = true;
          }
        }
        if (
          cur.actor_id &&
          cur.actor_kind === "pc" &&
          hpEvent &&
          nextHpCurrent !== null &&
          nextHpMax !== null
        ) {
          const upd = await client.query(
            `UPDATE actors
            SET data = jsonb_set(
                  data,
                  '{hp}',
                  COALESCE(data->'hp', '{}'::jsonb) || jsonb_build_object(
                    'current', $2::int,
                    'max', $3::int
                  ),
                  true
                ),
                updated_at = now()
            WHERE id = $1 AND campaign_id = $4 AND kind = 'pc'`,
            [cur.actor_id, nextHpCurrent, nextHpMax, user.campaignId]
          );
          if ((upd.rowCount ?? 0) > 0) syncedActors = true;
          await client.query(
            "UPDATE tokens SET hp_current = $2, hp_max = $3 WHERE actor_id = $1",
            [cur.actor_id, nextHpCurrent, nextHpMax]
          );
          await client.query(
            "UPDATE combatants SET hp_current = $2, hp_max = $3 WHERE actor_id = $1 AND kind = 'pc'",
            [cur.actor_id, nextHpCurrent, nextHpMax]
          );
        }

        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }

      await broadcastMapState(io, user.campaignId);
      if (hpEvent) publishEvent(io, user.campaignId, hpEvent);
      if (syncedCombat || hpEvent) await broadcastCombatState(io, user.campaignId);
      if (syncedActors) await notifyActorsSync(user.campaignId);
      ack({ ok: true });
    })().catch((err) => {
      ack({
        ok: false,
        error: err instanceof Error ? err.message : "Ошибка обновления токена",
      });
    });
  });

  // Копия с тем же листом, но без привязки к существующему участнику боя.
  socket.on("token:duplicate", async (input, callback) => {
    if (typeof callback !== "function") return;
    try {
      if (user.role !== "gm") throw new Error("Копировать токены может только мастер");
      const { tokenId } = parseInput(TokenIdSchema, input);
      const client = await pool.connect();
      let id: string;
      try {
        await client.query("BEGIN");
        const { rows: [source] } = await client.query<{
          scene_id: string; x: number; y: number; size_cells: number; width_cells: number; height_cells: number;
        }>(`SELECT t.scene_id, t.x, t.y, t.size_cells, s.width_cells, s.height_cells
            FROM tokens t JOIN scenes s ON s.id=t.scene_id
            WHERE t.id=$1 AND s.campaign_id=$2 AND s.is_active FOR UPDATE OF s, t`,
          [tokenId, user.campaignId]);
        if (!source) throw new Error("Токен недоступен на активной сцене");
        const { rows } = await client.query<{x: number; y: number; size_cells: number}>(
          "SELECT x, y, size_cells FROM tokens WHERE scene_id=$1", [source.scene_id]);
        const cell = nearestFreeCell(source, rows);
        if (!cell) throw new Error("На сцене нет свободного места для копии");
        const result = await client.query<{id: string}>(
          `INSERT INTO tokens (scene_id, actor_id, name, x, y, size_cells, hp_current, hp_max, hp_temp,
             conditions, is_hidden, color, image_url)
           SELECT scene_id, actor_id, left(name, 52) || ' (копия)', $2, $3, size_cells, hp_current, hp_max, hp_temp,
             conditions, is_hidden, color, image_url FROM tokens WHERE id=$1 RETURNING id`,
          [tokenId, cell.x, cell.y]);
        id = result.rows[0].id;
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally { client.release(); }
      await broadcastMapState(io, user.campaignId);
      callback({ ok: true, id });
    } catch (error) {
      callback({ ok: false, error: error instanceof Error ? error.message : "Ошибка создания копии" });
    }
  });

  socket.on("token:delete", (input, callback) => {
    const ack = typeof callback === "function" ? callback : () => {};
    void (async () => {
      if (user.role !== "gm") throw new Error("Удалять токены может только мастер");
      const { tokenId } = parseInput(TokenIdSchema, input);

      const res = await pool.query(
        `DELETE FROM tokens t
         USING scenes s
         WHERE t.id = $1 AND s.id = t.scene_id AND s.campaign_id = $2`,
        [tokenId, user.campaignId]
      );
      if (res.rowCount === 0) throw new Error("Токен не найден");

      await broadcastMapState(io, user.campaignId);
      ack({ ok: true });
    })().catch((err) => {
      ack({ ok: false, error: err instanceof Error ? err.message : "Ошибка удаления токена" });
    });
  });

  // Пинг («смотреть сюда») виден всем участникам кампании
  socket.on("map:ping", (input, callback) => {
    const ack = typeof callback === "function" ? callback : () => {};
    try {
      const data = parseInput(MapPingSchema, input);
      io.to(campaignRoom(user.campaignId)).emit("map:ping", {
        sceneId: data.sceneId,
        xCells: data.xCells,
        yCells: data.yCells,
        color: user.role === "gm" ? "#a855f7" : "#38bdf8",
        userName: user.name,
      });
      ack({ ok: true });
    } catch (err) {
      ack({ ok: false, error: err instanceof Error ? err.message : "Ошибка пинга" });
    }
  });
  // Привязка / отвязка существующего токена к участнику трекера боя
  socket.on("token:linkCombatant", (input, callback) => {
    const ack = typeof callback === "function" ? callback : () => {};
    void (async () => {
      if (user.role !== "gm") {
        throw new Error("Привязывать токены может только мастер");
      }
      const data = parseInput(TokenLinkCombatantSchema, input);

      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const tokenRes = await client.query<{ id: string; scene_id: string }>(
          `SELECT t.id, t.scene_id
           FROM tokens t
           JOIN scenes s ON s.id = t.scene_id
           WHERE t.id = $1 AND s.campaign_id = $2
           FOR UPDATE OF t`,
          [data.tokenId, user.campaignId]
        );
        const token = tokenRes.rows[0];
        if (!token) throw new Error("Токен не найден");

        if (data.combatantId === null) {
          await client.query(
            "UPDATE tokens SET combatant_id = NULL WHERE id = $1",
            [token.id]
          );
        } else {
          const cbtRes = await client.query<{
            id: string;
            hp_current: number;
            hp_max: number;
            hp_temp: number;
            is_hidden: boolean;
            conditions: string[];
          }>(
            `SELECT cbt.id, cbt.hp_current, cbt.hp_max, cbt.hp_temp,
                    cbt.is_hidden, cbt.conditions
             FROM combatants cbt
             JOIN combats c ON c.id = cbt.combat_id
             WHERE cbt.id = $1 AND c.campaign_id = $2`,
            [data.combatantId, user.campaignId]
          );
          const cbt = cbtRes.rows[0];
          if (!cbt) throw new Error("Участник боя не найден");

          // На одной сцене держим привязку 1 к 1 — если этот участник уже висел на другом токене, переносим
          await client.query(
            `UPDATE tokens
             SET combatant_id = NULL
             WHERE scene_id = $1 AND combatant_id = $2 AND id <> $3`,
            [token.scene_id, cbt.id, token.id]
          );

          // Трекер боя — источник правды: сразу копируем HP, состояния и скрытность на токен
          await client.query(
            `UPDATE tokens
             SET combatant_id = $2,
                 hp_current = $3,
                 hp_max = $4,
                 hp_temp = $5,
                 is_hidden = $6,
                 conditions = $7::jsonb
             WHERE id = $1`,
            [
              token.id,
              cbt.id,
              cbt.hp_current,
              cbt.hp_max,
              cbt.hp_temp,
              cbt.is_hidden,
              JSON.stringify(Array.isArray(cbt.conditions) ? cbt.conditions : []),
            ]
          );
        }

        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }

      await broadcastMapState(io, user.campaignId);
      await broadcastCombatState(io, user.campaignId);
      ack({ ok: true });
    })().catch((err) => {
      ack({
        ok: false,
        error: err instanceof Error ? err.message : "Ошибка привязки токена",
      });
    });
  });

  // Создание участника боя прямо из токена с автопривязкой
  socket.on("token:toCombat", (input, callback) => {
    const ack = typeof callback === "function" ? callback : () => {};
    void (async () => {
      if (user.role !== "gm") {
        throw new Error("Отправлять токены в бой может только мастер");
      }
      const data = parseInput(TokenToCombatSchema, input);

      const client = await pool.connect();
      let combatantId = "";
      try {
        await client.query("BEGIN");
        const combat = await lockCombat(user.campaignId, client);
        const tokenRes = await client.query<{
          id: string;
          name: string;
          combatant_id: string | null;
          hp_current: number | null;
          hp_max: number | null;
          hp_temp: number;
          is_hidden: boolean;
          conditions: string[];
          actor_kind: ActorKind | null;
          actor_id: string | null;
          actor_data: Partial<ActorData> | null;
        }>(
          `SELECT t.id, t.name, t.actor_id, t.combatant_id, t.hp_current, t.hp_max, t.hp_temp,
                  t.is_hidden, t.conditions,
                  a.kind AS actor_kind, a.data AS actor_data
           FROM tokens t
           JOIN scenes s ON s.id = t.scene_id
           LEFT JOIN actors a ON a.id = t.actor_id
           WHERE t.id = $1 AND s.campaign_id = $2
           FOR UPDATE OF t`,
          [data.tokenId, user.campaignId]
        );
        const token = tokenRes.rows[0];
        if (!token) throw new Error("Токен не найден");
        if (token.combatant_id) {
          throw new Error("Токен уже привязан к участнику боя");
        }

        const actorData = token.actor_data
          ? normalizeActorData(token.actor_data)
          : null;
        const kind: ActorKind = data.kind ?? token.actor_kind ?? "monster";
        const hpMax = Math.max(1, token.hp_max ?? actorData?.hp.max ?? 10);
        const hpCurrent = Math.max(
          0,
          Math.min(hpMax, token.hp_current ?? actorData?.hp.current ?? hpMax)
        );
        const hpTemp = Math.max(0, token.hp_temp ?? actorData?.hp.temp ?? 0);
        const ac = actorData ? actorData.ac : null;
        const dexMod = actorData ? getAbilityMod(actorData.abilities.dex) : 0;

        const initiativeExpr =
          dexMod === 0 ? "1d20" : `1d20${dexMod > 0 ? "+" : ""}${dexMod}`;
        const initiative =
          data.initiativeMode === "roll"
            ? roll(initiativeExpr).total
            : data.initiative ?? 10;

        const conditions = Array.isArray(token.conditions) ? token.conditions : [];

        await pushCombatUndo(user.campaignId, `В бой — ${token.name}`, client);
        const inserted = await client.query<{ id: string }>(
          `INSERT INTO combatants
             (combat_id, name, kind, initiative, hp_current, hp_max, hp_temp, ac, is_hidden, conditions, actor_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11)
           RETURNING id`,
          [
            combat.id,
            token.name,
            kind,
            initiative,
            hpCurrent,
            hpMax,
            hpTemp,
            ac,
            token.is_hidden,
            JSON.stringify(conditions),
            token.actor_id,
          ]
        );
        combatantId = inserted.rows[0].id;

        await client.query(
          `UPDATE tokens
           SET combatant_id = $2, hp_current = $3, hp_max = $4, hp_temp = $5
           WHERE id = $1`,
          [token.id, combatantId, hpCurrent, hpMax, hpTemp]
        );

        if (combat.is_active && combat.active_combatant_id === null) {
          await client.query(
            "UPDATE combats SET active_combatant_id = $2 WHERE id = $1",
            [combat.id, combatantId]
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
      await broadcastMapState(io, user.campaignId);
      ack({ ok: true, id: combatantId });
    })().catch((err) => {
      ack({
        ok: false,
        error: err instanceof Error ? err.message : "Ошибка отправки в бой",
      });
    });
  });
}
