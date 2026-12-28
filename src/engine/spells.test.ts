import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createDefaultActorData, type Spell } from "../types/dnd";
import { castAtTargets, castSpell, type SpellTarget } from "./spells";

const spell: Spell = { id: "s", name: "Вспышка", kind: "save", level: 1, ability: "dex",
  dice: "1d8", extraDice: "1d8", onSave: "half", addModifier: false, notes: "" };
const caster = createDefaultActorData();
caster.spellcastingAbility = "int";
caster.abilities.int = 16;
caster.spells = [spell];
caster.spellSlots = { 1: { current: 1, max: 1 } };
caster.pactSlots = { level: 2, current: 2, max: 2 };
const data = createDefaultActorData();
data.abilities.dex = 14;
data.savingThrows = { dex: true };
const target: SpellTarget = { id: "t", name: "Цель", ac: 14, kind: "pc", data, privateSheet: false };
const input = { actorId: "a", spellId: "s", targetId: "t", level: 1, pact: false };

describe("Книга заклинаний", () => {
  it("один расход и общий урон с независимым спасброском каждой цели", () => {
    const saves = [8, 9];
    let damageRolls = 0;
    const cast = castAtTargets(caster, "Маг", { ...input, targetId: null },
      [target, { ...target, id: "another" }], sides => {
        if (sides === 20) return saves.shift()!;
        damageRolls++;
        return 7;
      });
    assert.equal(damageRolls, 1);
    assert.equal(cast.data.spellSlots?.[1].current, 0);
    assert.deepEqual(cast.payloads.map(p => p.spell?.check?.total), [12, 13]);
    assert.deepEqual(cast.payloads.map(p => p.spell?.amount), [7, 3]);
    assert.deepEqual(cast.payloads.map(p => p.damageMeta?.targetCombatantId), ["t", "another"]);
  });
  it("при равенстве СЛ спасбросок успешен, половина округляется вниз", () => {
    const result = castSpell(caster, "Маг", input, target, n => n === 20 ? 9 : 7);
    assert.equal(result.payload.spell?.check?.total, 13);
    assert.equal(result.payload.spell?.amount, 3);
    assert.equal(result.data.spellSlots?.[1].current, 0);
    assert.equal(caster.spellSlots?.[1].current, 1);
  });
  it("магия договора усиливает урон при провале и расходуется отдельно", () => {
    const result = castSpell(caster, "Маг", { ...input, level: 2, pact: true }, target, () => 4);
    assert.equal(result.payload.spell?.amount, 8);
    assert.equal(result.data.pactSlots?.current, 1);
    assert.equal(result.data.spellSlots?.[1].current, 1);
  });
  it("заговор растёт с уровнем, крит удваивает кости, но не модификатор", () => {
    const hero = { ...caster, level: 5, spells: [{ ...spell, level: 0, kind: "attack" as const, addModifier: true }] };
    const cast = { ...input, level: 0 };
    const result = castSpell(hero, "Маг", cast, target, n => n === 20 ? 20 : 2);
    assert.equal(result.payload.spell?.amount, 11);
    assert.equal(result.data.spellSlots?.[1].current, 1);
    assert.equal(castSpell(hero, "Маг", cast, target, () => 1).payload.result, undefined);
  });
  it("отклоняет отсутствие листа, неверный круг и пустые ячейки", () => {
    assert.throws(() => castSpell(caster, "Маг", input, { ...target, data: null }), /листом/);
    assert.throws(() => castSpell(caster, "Маг", { ...input, pact: true }, target), /ячейки/);
    assert.throws(() => castSpell({ ...caster, spellSlots: {} }, "Маг", input, target), /ячейки/);
  });
  it("лечение использует модификатор, спасбросок без урона не бросает урон", () => {
    const heal = { ...spell, kind: "heal" as const, addModifier: true };
    const result = castSpell({ ...caster, spells: [heal] }, "Маг", { ...input, targetId: null }, null, () => 3);
    assert.equal(result.payload.spell?.amount, 6);
    const save = castSpell({ ...caster, spells: [{ ...spell, dice: "" }] }, "Маг", input, target);
    assert.ok(save.payload.spell?.check);
    assert.equal(save.payload.result, undefined);
  });
});
