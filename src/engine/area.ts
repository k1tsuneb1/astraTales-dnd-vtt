import type { TemplateDraft, TemplateShape } from "../types/map";

export function templateVertices(
  shape: Exclude<TemplateShape, "circle">,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  sizeFt: number,
  lineWidthFt: number,
  gridPx: number
): { points: number[]; labelX: number; labelY: number; text: string } {
  const px = x1 * gridPx;
  const py = y1 * gridPx;
  let dx = x2 - x1;
  let dy = y2 - y1;
  const dist = Math.hypot(dx, dy);
  if (dist < 1e-8) {
    dx = 1;
    dy = 0;
  } else {
    dx /= dist;
    dy /= dist;
  }
  const perpX = -dy;
  const perpY = dx;
  const len = (sizeFt / 5) * gridPx;

  if (shape === "cone") {
    // В D&D 5e ширина основания конуса на дистанции L равна L
    const halfW = len / 2;
    const bx = px + dx * len;
    const by = py + dy * len;
    return {
      points: [
        px,
        py,
        bx + perpX * halfW,
        by + perpY * halfW,
        bx - perpX * halfW,
        by - perpY * halfW,
      ],
      labelX: px + dx * len * 0.62,
      labelY: py + dy * len * 0.62,
      text: `Конус ${sizeFt} фт`,
    };
  }

  const halfW = shape === "cube" ? len / 2 : ((lineWidthFt / 5) * gridPx) / 2;
  const ex = px + dx * len;
  const ey = py + dy * len;
  return {
    points: [
      px + perpX * halfW,
      py + perpY * halfW,
      ex + perpX * halfW,
      ey + perpY * halfW,
      ex - perpX * halfW,
      ey - perpY * halfW,
      px - perpX * halfW,
      py - perpY * halfW,
    ],
    labelX: (px + ex) / 2,
    labelY: (py + ey) / 2,
    text:
      shape === "cube"
        ? `Куб ${sizeFt} фт`
        : `Линия ${sizeFt}×${lineWidthFt} фт`,
  };
}

// Рисование и попадания используют один выпуклый многоугольник.
// В координатах клеток размер единицы не зависит от масштаба клиента.
export function areaContains(t: TemplateDraft) {
  const epsilon = 1e-8;
  if (t.shape === "circle") {
    return (x: number, y: number) => Math.hypot(x - t.x1, y - t.y1) <= t.sizeFt / 5 + epsilon;
  }
  const { points } = templateVertices(t.shape, t.x1, t.y1, t.x2, t.y2, t.sizeFt, t.lineWidthFt, 1);
  return (x: number, y: number) => {
    // Обход вершин по часовой стрелке. Граница входит в область.
    for (let i = 0; i < points.length; i += 2) {
      const j = (i + 2) % points.length;
      const cross = (points[j] - points[i]) * (y - points[i + 1])
        - (points[j + 1] - points[i + 1]) * (x - points[i]);
      if (cross > epsilon) return false;
    }
    return true;
  };
}

export function tokensInArea<T extends { x: number; y: number; sizeCells: number }>(
  area: TemplateDraft, tokens: T[],
): T[] {
  const inside = areaContains(area);
  return tokens.filter(token => {
    for (let i = 0; i < token.sizeCells; i++) {
      for (let j = 0; j < token.sizeCells; j++) {
        if (inside(token.x + i + 0.5, token.y + j + 0.5)) return true;
      }
    }
    return false;
  });
}
