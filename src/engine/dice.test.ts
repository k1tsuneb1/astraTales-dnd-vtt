import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { roll } from "./dice";

function seqRng(values: number[]) {
  let i = 0;
  return () => {
    const val = values[i++];
    if (val === undefined) throw new Error("Кончились тестовые значения");
    return val;
  };
}

describe("dice engine", () => {
  it("считает обычный бросок с модификатором", () => {
    const res = roll("2d6 + 4", seqRng([3, 5]));
    assert.equal(res.total, 12);
  });

  it("обрабатывает преимущество (kh) и помеху (kl)", () => {
    const adv = roll("2d20kh1", seqRng([4, 17]));
    assert.equal(adv.total, 17);
    const advTerm = adv.terms[0];
    if (!advTerm || advTerm.kind !== "dice") assert.fail("Ожидался бросок кубов");
    assert.deepEqual(advTerm.rolls, [
      { value: 4, kept: false },
      { value: 17, kept: true },
    ]);

    const dis = roll("2d20kl1", seqRng([15, 3]));
    assert.equal(dis.total, 3);
  });

  it("при одинаковых значениях оставляет ровно keepCount кубов", () => {
    const res = roll("3d6kh1", seqRng([5, 5, 2]));
    assert.equal(res.total, 5);
  });

  it("считает составные формулы", () => {
    const res = roll("1d8 + 1d4 - 2", seqRng([6, 3]));
    assert.equal(res.total, 7);
  });

  it("выбрасывает ошибку на невалидные формулы", () => {
    for (const bad of ["", "abc", "2d6+", "2d20kh3", "0d6"]) {
      assert.throws(() => roll(bad));
    }
  });
});