import { it } from "node:test";
import assert from "node:assert/strict";
import { createDefaultActorData, type ActorAttack } from "../types/dnd";
import { d20Expression, weaponRolls } from "./attack";

it("лист и панель используют бонус владения только для попадания и удваивают только кости крита", () => {
  const data = createDefaultActorData();
  data.level = 5;
  data.abilities.dex = 16;
  const bow: ActorAttack = {
    id: "bow", name: "Лук", ability: "dex", proficient: true, bonusFlat: 1,
    damageDice: "1d8+1d4+1", damageType: "колющий",
  };
  assert.deepEqual(weaponRolls(data, bow, "adv"), {
    hitBonus: 7, attackExpr: "2d20kh1+7", dmgExpr: "1d8+1d4+1+3", critExpr: "2d8+2d4+1+3",
  });
  assert.equal(d20Expression(0, "normal"), "1d20");
  assert.equal(d20Expression(-2, "dis"), "2d20kl1-2");
});
