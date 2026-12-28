import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { applyHpChange, getHealthStatus, resolveDeathSave, tickDurations } from "./combat";

describe("combat hp engine", () => {
  it("урон сначала съедает временные HP, потом обычные", () => {
    assert.deepEqual(
      applyHpChange(20, 20, 5, { kind: "damage", amount: 3 }),
      { hpCurrent: 20, hpMax: 20, hpTemp: 2 }
    );
    assert.deepEqual(
      applyHpChange(20, 20, 5, { kind: "damage", amount: 12 }),
      { hpCurrent: 13, hpMax: 20, hpTemp: 0 }
    );
    // Урон больше остатка HP не уходит в минус
    assert.deepEqual(
      applyHpChange(4, 20, 0, { kind: "damage", amount: 50 }),
      { hpCurrent: 0, hpMax: 20, hpTemp: 0 }
    );
  });

  it("лечение не превышает max и не трогает временные HP", () => {
    assert.deepEqual(
      applyHpChange(10, 20, 4, { kind: "heal", amount: 50 }),
      { hpCurrent: 20, hpMax: 20, hpTemp: 4 }
    );
  });

  it("временные HP не складываются, выбирается большее", () => {
    assert.deepEqual(
      applyHpChange(10, 20, 8, { kind: "temp", amount: 5 }),
      { hpCurrent: 10, hpMax: 20, hpTemp: 8 }
    );
    assert.deepEqual(
      applyHpChange(10, 20, 8, { kind: "temp", amount: 12 }),
      { hpCurrent: 10, hpMax: 20, hpTemp: 12 }
    );
  });

  it("корректно определяет статус здоровья", () => {
    assert.equal(getHealthStatus(10, 10), "healthy");
    assert.equal(getHealthStatus(6, 10), "injured");
    assert.equal(getHealthStatus(5, 10), "bloodied");
    assert.equal(getHealthStatus(0, 10), "down");
  });

  it("отклоняет отрицательные и дробные значения", () => {
    assert.throws(() =>
      applyHpChange(10, 10, 0, { kind: "damage", amount: -3 })
    );
    assert.throws(() =>
      applyHpChange(10, 10, 0, { kind: "heal", amount: 2.5 })
    );
  });
});

describe("спасброски от смерти", () => {
  it("1 даёт два провала, 20 поднимает с 1 HP", () => {
    assert.deepEqual(resolveDeathSave(null, 1).saves, { successes: 0, failures: 2 });
    assert.deepEqual(resolveDeathSave({ successes: 0, failures: 2 }, 20), { hp: 1, saves: null });
  });
  it("10 — успех, 9 — провал, после трёх броски прекращаются", () => {
    const stable = resolveDeathSave({ successes: 2, failures: 0 }, 10);
    const dead = resolveDeathSave({ successes: 1, failures: 2 }, 9);
    assert.equal(stable.saves?.successes, 3);
    assert.equal(dead.saves?.failures, 3);
    assert.throws(() => resolveDeathSave(stable.saves, 1));
    assert.throws(() => resolveDeathSave(dead.saves, 20));
  });
});

it("в конце хода истекают только временные состояния", () => {
  assert.deepEqual(tickDurations(["А", "Б", "В"], { А: 1, Б: 2 }), {
    conditions: ["Б", "В"], durations: { Б: 1 },
  });
});
