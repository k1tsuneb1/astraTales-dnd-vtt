import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { PlacedTemplate } from "../types/map";
import { tokensInArea } from "../engine/area";
import { appendTemplate, isTokenCoveredByFog } from "./map";
import { pool } from "../db/pool";
import { normalizeActorData } from "../engine/actor";
import { castAtTargets, type SpellTarget } from "../engine/spells";
import type { ActorData, AreaCast, SpellCast } from "../types/dnd";
import type { SessionUser } from "../types/events";
import { lockCombat, saveRolls } from "./combat";

type AreaRow = SpellTarget & {
  tokenId: string; hidden: boolean; x: number; y: number; sizeCells: number; owner: string | null;
};

async function areaTargets(client: PoolClient, user: SessionUser, input: AreaCast, combatId: string, caster: ActorData) {
  const spell = caster.spells?.find(s => s.id === input.spellId);
  if (!spell || !["save", "damage", "heal"].includes(spell.kind)) {
    throw new Error("Для этого заклинания область недоступна");
  }
  const { rows: [scene] } = await client.query<{
    templates: PlacedTemplate[]; width_cells: number; height_cells: number; fog_data: string[];
  }>(`SELECT templates, width_cells, height_cells, fog_data FROM scenes
      WHERE id=$1 AND campaign_id=$2 AND is_active FOR UPDATE`, [input.sceneId, user.campaignId]);
  if (!scene) throw new Error("Сцена уже не активна");
  const place = input.placement;
  const area = "template" in place ? place.template : scene.templates.find(t => t.id === place.templateId);
  if (!area) throw new Error("Шаблон уже удалён");
  const cfg = spell.area;
  if (cfg && (area.shape !== cfg.shape || area.sizeFt !== cfg.sizeFt ||
      (cfg.shape === "line" && area.lineWidthFt !== cfg.lineWidthFt))) {
    throw new Error("Шаблон не соответствует сохранённому заклинанию");
  }
  if ("template" in place) {
    appendTemplate(scene, place.template, user.id);
    await client.query("UPDATE scenes SET templates=$2 WHERE id=$1", [input.sceneId, JSON.stringify(scene.templates)]);
  }

  const { rows } = await client.query<AreaRow>(
    `SELECT t.id AS "tokenId", t.x, t.y, t.size_cells AS "sizeCells", t.name,
            b.id, COALESCE(b.kind,a.kind,'npc') AS kind, b.ac,
            CASE WHEN a.id IS NOT NULL THEN jsonb_build_object(
              'level', a.data->'level', 'abilities', a.data->'abilities', 'savingThrows', a.data->'savingThrows'
            ) END AS data,
            (t.is_hidden OR COALESCE(b.is_hidden,false)) AS hidden, ta.owner_id AS owner,
            (a.is_hidden OR a.kind <> 'pc') AS "privateSheet"
     FROM tokens t
     LEFT JOIN combatants b ON b.id=t.combatant_id AND b.combat_id=$2
     LEFT JOIN actors ta ON ta.id=t.actor_id AND ta.campaign_id=$3
     LEFT JOIN actors a ON a.id=COALESCE(b.actor_id,ta.id) AND a.campaign_id=$3
     WHERE t.scene_id=$1 ORDER BY t.name, t.id FOR SHARE OF t`,
    [input.sceneId, combatId, user.campaignId]);
  const fog = new Set(scene.fog_data);
  const seen = new Set<string>();
  const targets = tokensInArea(area, rows).flatMap(row => {
    if (spell.kind === "save" && !row.data) return [];
    if (row.id && seen.has(row.id)) return [];
    if (row.id) seen.add(row.id);
    const covered = isTokenCoveredByFog(row.x, row.y, row.sizeCells, fog);
    return [{
      target: { ...row, data: row.data ? normalizeActorData(row.data) : null },
      secret: row.hidden || covered,
      visible: user.role === "gm" || (!row.hidden && (!covered || row.owner === user.id)),
    }];
  });
  if (!targets.some(t => t.visible)) throw new Error("Нет доступных целей в области. Проверь карту и привязку листов");
  return targets;
}

export async function resolveSpell(user: SessionUser, input: SpellCast | AreaCast, auto: boolean) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const combat = await lockCombat(user.campaignId, client);
    const { rows: [actor] } = await client.query<{ name: string; data: ActorData; is_hidden: boolean }>(
      `SELECT name, data, is_hidden FROM actors
       WHERE id=$1 AND campaign_id=$2 AND ($3::boolean OR owner_id=$4) FOR UPDATE`,
      [input.actorId, user.campaignId, user.role === "gm", user.id]);
    if (!actor) throw new Error("Нет доступа к листу заклинателя");
    const caster = normalizeActorData(actor.data);
    let targets: { target: SpellTarget | null; secret: boolean }[] = [{ target: null, secret: false }];
    if ("placement" in input) {
      targets = await areaTargets(client, user, input, combat.id, caster);
    } else if (input.targetId) {
      const { rows: [row] } = await client.query<SpellTarget & { is_hidden: boolean }>(
        `SELECT b.id, b.name, b.kind, b.ac, b.is_hidden, a.data,
                (a.is_hidden OR a.kind <> 'pc') AS "privateSheet"
         FROM combatants b LEFT JOIN actors a ON a.id=b.actor_id AND a.campaign_id=$1
         WHERE b.combat_id=$2 AND b.id=$3 AND ($4::boolean OR NOT b.is_hidden)`,
        [user.campaignId, combat.id, input.targetId, user.role === "gm"]);
      if (!row) throw new Error("Цель недоступна");
      targets = [{ secret: row.is_hidden, target: { ...row, data: row.data ? normalizeActorData(row.data) : null } }];
    }
    const cast = "placement" in input ? { ...input, targetId: null } : input;
    const { data, payloads } = castAtTargets(caster, actor.name, cast, targets.map(t => t.target));
    if (input.level) {
      data.slotRevision = randomUUID();
      await client.query("UPDATE actors SET data=$2, updated_at=now() WHERE id=$1", [input.actorId, data]);
    }
    const saved = await saveRolls(client, user, payloads.map((payload, i) => ({
      payload, secret: actor.is_hidden || targets[i].secret,
    })), auto);
    await client.query("COMMIT");
    return saved;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
