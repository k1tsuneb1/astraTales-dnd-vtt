import type { SceneView } from "../types/map";

type Grid = Pick<SceneView, "widthCells" | "heightCells" | "gridPx">;

export function fitScene(scene: Grid, viewport: { width: number; height: number }) {
  const width = Math.max(1, viewport.width);
  const height = Math.max(1, viewport.height);
  const mapW = scene.widthCells * scene.gridPx;
  const mapH = scene.heightCells * scene.gridPx;
  const insetX = width <= 720 ? 12 : 60;
  const scale = Math.min(1.25, Math.max(1, width - insetX * 2) / mapW, Math.max(1, height - 140) / mapH);
  return { scale, x: (width - mapW * scale) / 2, y: (height - mapH * scale) / 2 };
}

export function zoomScale(current: number, fit: number, deltaY: number) {
  // После расширения окна текущий масштаб может быть меньше нового минимума.
  const minimum = Math.min(0.25, fit, current);
  return Math.min(3, Math.max(minimum, deltaY < 0 ? current * 1.12 : current / 1.12));
}

// Свободная полоса между открытыми окнами у нижнего края карты.
export function actionBarBounds(width: number, panels: { left: number; right: number }[]) {
  const edge = 10;
  let start = edge;
  let best = { left: edge, width: 0 };
  for (const rect of [...panels].sort((a, b) => a.left - b.left).concat({ left: width, right: width })) {
    const gap = rect.left - edge - start;
    if (gap > best.width) best = { left: start, width: gap };
    start = Math.max(start, rect.right + edge);
  }
  // Если карта закрыта крупным окном, панель остаётся под ним.
  if (best.width < 260) best = { left: edge, width: Math.max(0, width - 2 * edge) };
  const w = Math.min(660, best.width);
  return { left: Math.max(best.left, Math.min((width - w) / 2, best.left + best.width - w)), width: w };
}
