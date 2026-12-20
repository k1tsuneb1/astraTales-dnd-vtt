import { pool } from "./pool";
import { roll } from "../engine/dice";
import { getAbilityMod, type ActorData } from "../types/dnd";

async function main() {
  let campaignId: string | null = null;

  try {
    const campaignRes = await pool.query<{ id: string }>(
      "INSERT INTO campaigns (name) VALUES ($1) RETURNING id",
      ["Тестовая кампания AstraTales"]
    );
    const campaign = campaignRes.rows[0];
    if (!campaign) throw new Error("Не удалось создать кампанию");
    campaignId = campaign.id;

    const gmRes = await pool.query<{ id: string }>(
      "INSERT INTO users (campaign_id, name, role) VALUES ($1, $2, 'gm') RETURNING id",
      [campaignId, "Мастер"]
    );
    const gmId = gmRes.rows[0]?.id;

    const heroData: ActorData = {
      level: 3,
      ac: 16,
      proficiencyBonus: 2,
      speedFt: 30,
      abilities: { str: 16, dex: 12, con: 14, int: 10, wis: 10, cha: 13 },
      hp: { current: 28, max: 28, temp: 0 },
      effects: [],
    };

    const actorRes = await pool.query<{ id: string }>(
      `INSERT INTO actors (campaign_id, owner_id, name, kind, data)
       VALUES ($1, $2, $3, 'pc', $4::jsonb)
       RETURNING id`,
      [campaignId, gmId, "Торин", JSON.stringify(heroData)]
    );

    const attackBonus =
      getAbilityMod(heroData.abilities.str) + heroData.proficiencyBonus;
    const attackRoll = roll(`1d20+${attackBonus}`);
    const secretRoll = roll("1d20+2");

    await pool.query(
      `INSERT INTO combat_log (campaign_id, user_id, event_type, is_secret, payload)
       VALUES
         ($1, $2, 'roll', false, $3::jsonb),
         ($1, $2, 'roll', true,  $4::jsonb)`,
      [
        campaignId,
        gmId,
        JSON.stringify({ actorId: actorRes.rows[0]?.id, label: "Атака", result: attackRoll }),
        JSON.stringify({ label: "Скрытая проверка мастера", result: secretRoll }),
      ]
    );

    const playerView = await pool.query<{ event_type: string; payload: unknown }>(
      "SELECT event_type, payload FROM combat_log WHERE campaign_id = $1 AND is_secret = false",
      [campaignId]
    );
    const gmView = await pool.query<{ count: string }>(
      "SELECT count(*) FROM combat_log WHERE campaign_id = $1",
      [campaignId]
    );

    console.log("Атака Торина:", attackRoll.total, attackRoll.expression);
    console.log("Видит игрок записей:", playerView.rowCount);
    console.log("Видит мастер записей:", gmView.rows[0]?.count);
  } finally {
    if (campaignId) {
      await pool.query("DELETE FROM campaigns WHERE id = $1", [campaignId]);
    }
    await pool.end();
  }
}

main().catch((err) => {
  console.error("Smoke-test упал:", err);
  process.exitCode = 1;
});