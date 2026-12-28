import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  applyHitDieSpend,
  applyLongRest,
  applyShortRest,
  normalizeActorData,
} from "./actor";
import {
  getPassivePerception,
  getProficiencyBonus,
  getSkillBonus,
  getSpellAttackBonus,
  getSpellSaveDc,
} from "../types/dnd";

describe("actor engine", () => {
  it("автоматический AC учитывает ЛОВ только в режиме без доспехов", () => {
    const abilities = { str: 10, dex: 16, con: 10, int: 10, wis: 10, cha: 10 };
    assert.equal(normalizeActorData({ abilities, ac: 17 }).ac, 17);
    assert.equal(normalizeActorData({ abilities, ac: 17, unarmored: true }).ac, 13);
    assert.equal(normalizeActorData({ abilities: { ...abilities, dex: 7 }, unarmored: true }).ac, 8);
  });

  it("считает производные характеристики 5e", () => {
    const data = normalizeActorData({
      level: 5, // БМ = +3
      abilities: { str: 16, dex: 14, con: 14, int: 10, wis: 12, cha: 18 },
      skills: { perception: 2, athletics: 1 }, // компетентность и владение
      spellcastingAbility: "cha",
    });

    assert.equal(getProficiencyBonus(5), 3);
    // perception: WIS(+1) + 2*БМ(+6) = +7; пассивная = 17
    assert.equal(getSkillBonus(data, "perception"), 7);
    assert.equal(getPassivePerception(data), 17);
    assert.equal(getSkillBonus(data, "athletics"), 6);
    // DC = 8 + 3 + 4 = 15, атака = 3 + 4 = 7
    assert.equal(getSpellSaveDc(data), 15);
    assert.equal(getSpellAttackBonus(data), 7);
  });

  it("снижает текущие HP до нового максимума, сохраняя временные", () => {
    const data = normalizeActorData({ hp: { current: 18, max: 12, temp: 4 } });
    assert.deepEqual(data.hp, { current: 12, max: 12, temp: 4 });
  });

  it("короткий отдых восстанавливает только магию договора", () => {
    const data = normalizeActorData({
      hp: { current: 5, max: 20, temp: 3 },
      spellSlots: { 1: { current: 0, max: 2 } },
      pactSlots: { level: 3, current: 0, max: 2 },
    });

    const after = applyShortRest(data);
    assert.equal(after.hp.current, 5);
    assert.equal(after.spellSlots?.[1]?.current, 0);
    assert.equal(after.pactSlots?.current, 2);
  });

  it("длинный отдых восстанавливает HP, слоты, половину костей хитов и снимает истощение", () => {
    const data = normalizeActorData({
      level: 5,
      hp: { current: 4, max: 35, temp: 7 },
      hitDice: { die: 8, current: 1, max: 5 },
      spellSlots: { 1: { current: 0, max: 4 }, 2: { current: 1, max: 3 } },
      pactSlots: { level: 2, current: 0, max: 2 },
      exhaustion: 2,
    });

    const after = applyLongRest(data);
    assert.deepEqual(after.hp, { current: 35, max: 35, temp: 0 });
    assert.equal(after.spellSlots?.[1]?.current, 4);
    assert.equal(after.spellSlots?.[2]?.current, 3);
    assert.equal(after.pactSlots?.current, 2);
    // floor(5 / 2) = 2 -> 1 + 2 = 3
    assert.equal(after.hitDice?.current, 3);
    assert.equal(after.exhaustion, 1);
  });

  it("трата кости хитов не уходит выше max HP и не лечит отрицательно", () => {
    const data = normalizeActorData({
      hp: { current: 18, max: 20, temp: 0 },
      hitDice: { die: 8, current: 1, max: 2 },
    });

    const res = applyHitDieSpend(data, 6);
    assert.equal(res.healed, 2);
    assert.equal(res.data.hp.current, 20);
    assert.equal(res.data.hitDice?.current, 0);
    assert.throws(() => applyHitDieSpend(res.data, 4));

    const zero = applyHitDieSpend(
      normalizeActorData({
        hp: { current: 5, max: 10, temp: 0 },
        hitDice: { die: 6, current: 1, max: 1 },
      }),
      -2
    );
    assert.equal(zero.healed, 0);
    assert.equal(zero.data.hp.current, 5);
  });
});
