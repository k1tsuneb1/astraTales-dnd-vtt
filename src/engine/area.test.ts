import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { areaContains, tokensInArea } from "./area";
import type { TemplateDraft } from "../types/map";

const area: TemplateDraft = {
  shape: "circle", x1: 0.5, y1: 0.5, x2: 3.5, y2: 0.5, sizeFt: 15, lineWidthFt: 5, color: "#ff8800",
};

describe("Шаблоны областей", () => {
  it("включает границу, считает крупный токен один раз и отличает копии", () => {
    const tokens = [
      { x: 3, y: 0, sizeCells: 3 }, { x: 3, y: 0, sizeCells: 1 },
      { x: 0, y: 0, sizeCells: 2 }, { x: 3, y: 1, sizeCells: 1 },
    ];
    assert.deepEqual(tokensInArea(area, tokens), tokens.slice(0, 3));
  });
  it("учитывает каждую клетку, а не только начало токена", () => {
    const t = { x: 1, y: 1, sizeCells: 4 };
    assert.deepEqual(tokensInArea({ ...area, x1: 5.5, y1: 4.5, sizeFt: 5 }, [t]), [t]);
  });
  it("у конуса ширина растёт от вершины к основанию", () => {
    const hit = areaContains({ ...area, shape: "cone" });
    assert.ok(hit(0.5, 0.5) && hit(3.5, 2) && hit(2.5, -0.5));
    assert.ok(!hit(1.5, 1.5) && !hit(3.51, 0.5) && !hit(0, 0.5));
  });
  it("куб поворачивается вокруг середины начального ребра", () => {
    const hit = areaContains({ ...area, shape: "cube", x2: 0.5, y2: 0 });
    assert.ok(hit(2, -2.5) && hit(-1, 0.5));
    assert.ok(!hit(0.5, 0.51) && !hit(2.01, -1));
  });
  it("диагональная линия учитывает длину и ширину в футах", () => {
    const line = { ...area, shape: "line" as const, y2: 3.5 };
    const hit = areaContains(line);
    assert.ok(hit(2.5, 2.5) && !hit(3.5, 3.5) && !hit(1.5, 2.5));
    assert.ok(areaContains({ ...line, lineWidthFt: 10 })(1.5, 2.5));
  });
});
