import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { actionBarBounds, fitScene, zoomScale } from "./viewport";

describe("Камера карты", () => {
  const scene = { widthCells: 24, heightCells: 14, gridPx: 72 };
  it("показывает карту целиком в узком окне", () => {
    const { scale, x, y } = fitScene(scene, { width: 390, height: 720 });
    assert.ok(x >= 11.99 && y >= 70);
    assert.ok(x + scale * 24 * 72 <= 378.01);
    assert.ok(y + scale * 14 * 72 <= 650);
    assert.equal(zoomScale(scale, scale, 1), scale);
    assert.equal(zoomScale(scale, 1, 1), scale);
    assert.ok(zoomScale(scale, scale, -1) > scale);
  });

  it("сохраняет поля сверху и снизу и предел увеличения", () => {
    const view = fitScene(scene, { width: 1280, height: 720 });
    assert.equal(view.y, 70);
    assert.equal(zoomScale(3, view.scale, -1), 3);
    assert.equal(zoomScale(0.25, view.scale, 1), 0.25);
  });
});

it("панель токена помещается между плавающими окнами при 1280×720", () => {
  const chat = { left: 820, right: 1260 };
  assert.deepEqual(actionBarBounds(1280, [chat]), { left: 150, width: 660 });
  assert.deepEqual(actionBarBounds(1280, [chat, { left: 112, right: 502 }]), { left: 512, width: 298 });
  assert.deepEqual(actionBarBounds(390, []), { left: 10, width: 370 });
});
