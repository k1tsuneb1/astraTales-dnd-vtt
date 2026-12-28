import { templateVertices } from "../../src/engine/area";
import { useEffect, useRef } from "react";
import { fitScene, zoomScale } from "../../src/engine/viewport";
import {
  Application,
  Container,
  Graphics,
  ImageSource,
  Sprite,
  Text,
  Texture,
} from "pixi.js";
import type {
  FogShape,
  MapPingEvent,
  MapTool,
  SceneView,
  TemplateConfig,
  TemplateDraft,
  TemplateShape,
  TokenView,
} from "../../src/types/map";

type Props = {
  scene: SceneView | null;
  tokens: TokenView[];
  isGm: boolean;
  tool: MapTool;
  selectedTokenId: string | null;
  targetCombatantId: string | null;
  activeCombatantId: string | null;
  fogShape: FogShape;
  fogBrushSize: number;
  templateConfig: TemplateConfig;
  placedTemplates: TemplateDraft[];
  areaTargets?: Set<string>;
  resetSignal: number;
  incomingPing: { seq: number; ping: MapPingEvent } | null;
  onTokenMenu: (tokenId: string, x: number, y: number) => void;
  onSelectToken: (tokenId: string | null) => void;
  onSelectTarget: (combatantId: string | null) => void;
  onMoveToken: (tokenId: string, x: number, y: number) => void;
  onFogBatch: (sceneId: string, mode: "add" | "remove", cells: string[]) => void;
  onPing: (sceneId: string, xCells: number, yCells: number) => void;
  onAddTemplate: (sceneId: string, tpl: TemplateDraft) => void;
};

type ActivePing = {
  gfx: Graphics;
  label: Text;
  x: number;
  y: number;
  color: number;
  age: number;
  duration: number;
};

const TEMPLATE_COLORS: Record<TemplateShape, string> = {
  circle: "#f97316",
  cone: "#f59e0b",
  cube: "#38bdf8",
  line: "#a855f7",
};

function parseHex(hex: string, fallback = 0x4ade80): number {
  const clean = hex.replace("#", "");
  const num = Number.parseInt(clean, 16);
  return Number.isFinite(num) ? num : fallback;
}

function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

function clampCell(val: number, max: number): number {
  return Math.max(0, Math.min(Math.max(0, max - 1), val));
}




function drawTemplateOn(
  gfx: Graphics,
  label: Text,
  tpl: TemplateDraft,
  gridPx: number
) {
  const color = parseHex(tpl.color, 0xf97316);
  gfx.clear();

  if (tpl.shape === "circle") {
    const cx = tpl.x1 * gridPx;
    const cy = tpl.y1 * gridPx;
    const r = (tpl.sizeFt / 5) * gridPx;
    gfx
      .circle(cx, cy, r)
      .fill({ color, alpha: 0.22 })
      .stroke({ width: 2.5, color, alpha: 0.92 })
      .circle(cx, cy, 4.5)
      .fill({ color, alpha: 0.95 });
    label.text = `Сфера R${tpl.sizeFt} фт`;
    label.x = cx;
    label.y = cy;
    return;
  }

  const geom = templateVertices(
    tpl.shape,
    tpl.x1,
    tpl.y1,
    tpl.x2,
    tpl.y2,
    tpl.sizeFt,
    tpl.lineWidthFt,
    gridPx
  );
  gfx
    .poly(geom.points)
    .fill({ color, alpha: 0.22 })
    .stroke({ width: 2.5, color, alpha: 0.92 })
    .circle(tpl.x1 * gridPx, tpl.y1 * gridPx, 4.5)
    .fill({ color, alpha: 0.95 });
  label.text = geom.text;
  label.x = geom.labelX;
  label.y = geom.labelY;
}

export function MapCanvas({
  scene,
  tokens,
  isGm,
  tool,
  selectedTokenId,
  targetCombatantId,
  activeCombatantId,
  fogShape,
  fogBrushSize,
  templateConfig,
  placedTemplates,
  areaTargets,
  resetSignal,
  incomingPing,
  onTokenMenu,
  onSelectToken,
  onSelectTarget,
  onMoveToken,
  onFogBatch,
  onPing,
  onAddTemplate,
}: Props) {
  const hostRef = useRef<HTMLDivElement | null>(null);

  const sceneRef = useRef<SceneView | null>(scene);
  const tokensRef = useRef<TokenView[]>(tokens);
  const isGmRef = useRef(isGm);
  const toolRef = useRef<MapTool>(tool);
  const selectedIdRef = useRef<string | null>(selectedTokenId);
  const targetCombatantIdRef = useRef<string | null>(targetCombatantId);
  const activeCombatantIdRef = useRef<string | null>(activeCombatantId);
  const fogShapeRef = useRef<FogShape>(fogShape);
  const fogBrushSizeRef = useRef<number>(fogBrushSize);
  const templateConfigRef = useRef<TemplateConfig>(templateConfig);
  const placedTemplatesRef = useRef<TemplateDraft[]>(placedTemplates);
  const areaRef = useRef(areaTargets);
  areaRef.current = areaTargets;
  const callbacksRef = useRef({
    onTokenMenu,
    onSelectToken,
    onSelectTarget,
    onMoveToken,
    onFogBatch,
    onPing,
    onAddTemplate,
  });

  sceneRef.current = scene;
  tokensRef.current = tokens;
  isGmRef.current = isGm;
  toolRef.current = tool;
  selectedIdRef.current = selectedTokenId;
  targetCombatantIdRef.current = targetCombatantId;
  activeCombatantIdRef.current = activeCombatantId;
  fogShapeRef.current = fogShape;
  fogBrushSizeRef.current = fogBrushSize;
  templateConfigRef.current = templateConfig;
  placedTemplatesRef.current = placedTemplates;
  callbacksRef.current = {
    onTokenMenu,
    onSelectToken,
    onSelectTarget,
    onMoveToken,
    onFogBatch,
    onPing,
    onAddTemplate,
  };

  const apiRef = useRef<{
    redrawScene: () => void;
    redrawTokens: () => void;
    redrawFog: (previewSet?: Set<string>) => void;
    redrawTemplates: () => void;
    clearToolPreview: () => void;
    centerView: () => void;
    fitAfterResize: () => void;
    spawnPing: (ping: MapPingEvent) => void;
  } | null>(null);

  const lastCenteredSceneIdRef = useRef<string | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    let cancelled = false;
    let initialized = false;
    let cleanupListeners = () => {};
    let cleanupTextures = () => {};
    const app = new Application();

    void (async () => {
      await app.init({
        resizeTo: host,
        background: "#090b10",
        antialias: true,
        autoDensity: true,
        resolution: window.devicePixelRatio || 1,
      });

      if (cancelled) {
        app.destroy(true, { children: true });
        return;
      }

      initialized = true;
      host.appendChild(app.canvas);

      // Слои игрового поля (снизу вверх)
      const world = new Container();
      const bgLayer = new Container();
      const gridLayer = new Graphics();
      const templatesLayer = new Container();
      const templatePreviewLayer = new Container();
      const tokensLayer = new Container();
      const fogLayer = new Graphics();
      const fogPreviewGfx = new Graphics();
      const rulerLayer = new Container();
      const pingsLayer = new Container();

      world.addChild(
        bgLayer,
        gridLayer,
        templatesLayer,
        templatePreviewLayer,
        tokensLayer,
        fogLayer,
        fogPreviewGfx,
        rulerLayer,
        pingsLayer
      );
      app.stage.addChild(world);

      const previewTplGfx = new Graphics();
      const previewTplLabel = new Text({
        text: "",
        style: {
          fontFamily: "system-ui, sans-serif",
          fontSize: 13,
          fontWeight: "700",
          fill: 0xffffff,
          stroke: { color: 0x090b10, width: 4 },
        },
      });
      previewTplLabel.anchor.set(0.5);
      templatePreviewLayer.addChild(previewTplGfx, previewTplLabel);
      templatePreviewLayer.visible = false;

      // Кэш текстур для фонов и портретов токенов
      const textureCache = new Map<string, Texture>();
      const loadingUrls = new Set<string>();
      const failedUrls = new Set<string>();

      function requestTexture(url: string, onReady: () => void): Texture | null {
        const cached = textureCache.get(url);
        if (cached) return cached;
        if (loadingUrls.has(url) || failedUrls.has(url)) return null;

        loadingUrls.add(url);
        const img = new Image();
        img.crossOrigin = "anonymous";
        img.onload = () => {
          loadingUrls.delete(url);
          if (cancelled) return;
          const tex = new Texture({ source: new ImageSource({ resource: img }) });
          textureCache.set(url, tex);
          onReady();
        };
        img.onerror = () => {
          loadingUrls.delete(url);
          failedUrls.add(url);
        };
        img.src = url;
        return null;
      }

      cleanupTextures = () => {
        for (const tex of textureCache.values()) {
          tex.destroy(true);
        }
        textureCache.clear();
      };

      const tokenNodes = new Map<string, Container>();
      const activePings: ActivePing[] = [];

      let autoFit = true;
      function centerView() {
        autoFit = true;
        const sc = sceneRef.current;
        if (!sc) return;
        const { scale, x, y } = fitScene(sc, app.screen);
        world.scale.set(scale);
        world.position.set(x, y);
      }

      function redrawScene() {
        bgLayer.removeChildren().forEach((c) => c.destroy({ children: true }));
        gridLayer.clear();

        const sc = sceneRef.current;
        if (!sc) return;

        const mapW = sc.widthCells * sc.gridPx;
        const mapH = sc.heightCells * sc.gridPx;

        const base = new Graphics().rect(0, 0, mapW, mapH).fill({ color: 0x131824 });
        bgLayer.addChild(base);

        if (sc.backgroundUrl) {
          const tex = requestTexture(sc.backgroundUrl, redrawScene);
          if (tex) {
            const sprite = new Sprite(tex);
            sprite.width = mapW;
            sprite.height = mapH;
            // Смещаем подложку относительно общей системы координат клеток,
            // чтобы туман, токены, пинги и измерения остались на одной сетке.
            sprite.position.set(-sc.gridOffsetX, -sc.gridOffsetY);
            if (sc.gridOffsetX || sc.gridOffsetY) {
              const bounds = new Graphics().rect(0, 0, mapW, mapH).fill(0xffffff);
              bgLayer.addChild(bounds);
              sprite.mask = bounds;
            }
            bgLayer.addChild(sprite);
          }
        }

        for (let x = 0; x <= sc.widthCells; x++) {
          gridLayer.moveTo(x * sc.gridPx, 0).lineTo(x * sc.gridPx, mapH);
        }
        for (let y = 0; y <= sc.heightCells; y++) {
          gridLayer.moveTo(0, y * sc.gridPx).lineTo(mapW, y * sc.gridPx);
        }
        gridLayer.stroke({ width: 1, color: 0x94a3b8, alpha: sc.gridOpacity / 100 });

        gridLayer.rect(0, 0, mapW, mapH).stroke({ width: 3, color: 0x475569, alpha: 0.8 });
      }

      function redrawTemplates() {
        templatesLayer.removeChildren().forEach((c) => c.destroy({ children: true }));
        const sc = sceneRef.current;
        if (!sc) return;

        for (const tpl of placedTemplatesRef.current) {
          const holder = new Container();
          const gfx = new Graphics();
          const label = new Text({
            text: "",
            style: {
              fontFamily: "system-ui, sans-serif",
              fontSize: 13,
              fontWeight: "700",
              fill: 0xffffff,
              stroke: { color: 0x090b10, width: 4 },
            },
          });
          label.anchor.set(0.5);
          drawTemplateOn(gfx, label, tpl, sc.gridPx);
          holder.addChild(gfx, label);
          templatesLayer.addChild(holder);
        }
      }

      function redrawFog(previewOverride?: Set<string>) {
        fogLayer.clear();
        const sc = sceneRef.current;
        if (!sc) return;

        const fogSet = previewOverride ?? new Set(sc.fogCells);
        if (fogSet.size === 0) return;

        for (const key of fogSet) {
          const [xs, ys] = key.split(",");
          const x = Number(xs);
          const y = Number(ys);
          if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
          fogLayer.rect(x * sc.gridPx, y * sc.gridPx, sc.gridPx, sc.gridPx);
        }

        fogLayer.fill({
          color: 0x07090e,
          alpha: isGmRef.current ? 0.5 : 1,
        });
      }

      function redrawTokens() {
        tokensLayer.removeChildren().forEach((c) => c.destroy({ children: true }));
        tokenNodes.clear();

        const sc = sceneRef.current;
        if (!sc) return;

        for (const token of tokensRef.current) {
          const sizePx = token.sizeCells * sc.gridPx;
          const radius = sizePx * 0.44;
          const borderColor = parseHex(token.color, 0x4ade80);
          const isSelected = selectedIdRef.current === token.id;
          const isActiveTurn =
            activeCombatantIdRef.current !== null &&
            token.combatantId === activeCombatantIdRef.current;
          const isTarget = areaRef.current ? areaRef.current.has(token.id) :
            targetCombatantIdRef.current !== null &&
            token.combatantId === targetCombatantIdRef.current;

          const container = new Container();
          container.x = token.x * sc.gridPx + sizePx / 2;
          container.y = token.y * sc.gridPx + sizePx / 2;
          container.alpha = token.isHidden ? 0.55 : 1;

          const base = new Graphics();
          base.circle(0, 3, radius).fill({ color: 0x000000, alpha: 0.35 });
          if (isSelected) {
            base
              .circle(0, 0, radius + 6)
              .stroke({ width: 3, color: 0xa78bfa, alpha: 0.95 });
          }
          if (isActiveTurn) {
            base
              .circle(0, 0, radius + 12)
              .fill({ color: 0xfbbf24, alpha: 0.16 })
              .circle(0, 0, radius + 10)
              .stroke({ width: 3.5, color: 0xfbbf24, alpha: 0.95 });
          }
          if (isTarget) {
            const tR = isActiveTurn ? radius + 16 : radius + 9;
            base
              .circle(0, 0, tR)
              .stroke({ width: 3, color: 0xef4444, alpha: 0.95 })
              .moveTo(-tR - 5, 0)
              .lineTo(-tR + 4, 0)
              .moveTo(tR - 4, 0)
              .lineTo(tR + 5, 0)
              .moveTo(0, -tR - 5)
              .lineTo(0, -tR + 4)
              .moveTo(0, tR - 4)
              .lineTo(0, tR + 5)
              .stroke({ width: 2.5, color: 0xef4444, alpha: 0.95 });
          }
          base.circle(0, 0, radius).fill({ color: 0x1e2433 });
          container.addChild(base);

          let hasPortrait = false;
          if (token.imageUrl) {
            const tex = requestTexture(token.imageUrl, redrawTokens);
            if (tex) {
              const sprite = new Sprite(tex);
              const coverScale = Math.max(
                (radius * 2) / tex.width,
                (radius * 2) / tex.height
              );
              sprite.anchor.set(0.5);
              sprite.scale.set(coverScale);

              const mask = new Graphics()
                .circle(0, 0, Math.max(4, radius - 3))
                .fill({ color: 0xffffff });
              container.addChild(mask);
              sprite.mask = mask;
              container.addChild(sprite);
              hasPortrait = true;
            }
          }

          if (!hasPortrait) {
            const label = new Text({
              text: initialsOf(token.name),
              style: {
                fontFamily: "system-ui, sans-serif",
                fontSize: Math.max(12, Math.floor(radius * 0.72)),
                fontWeight: "700",
                fill: 0xf1f5f9,
              },
            });
            label.anchor.set(0.5);
            container.addChild(label);
          }

          const ring = new Graphics()
            .circle(0, 0, radius)
            .stroke({ width: Math.max(3, sc.gridPx * 0.055), color: borderColor });
          container.addChild(ring);

          if (token.hpCurrent !== null && token.hpMax !== null && token.hpMax > 0) {
            const ratio = Math.max(0, Math.min(1, token.hpCurrent / token.hpMax));
            const barW = radius * 1.65;
            const barH = 6;
            const barX = -barW / 2;
            const barY = -radius - 10;
            const hpColor =
              ratio <= 0 ? 0xef4444 : ratio <= 0.5 ? 0xf97316 : 0x22c55e;
            const hpBar = new Graphics()
              .rect(barX, barY, barW, barH)
              .fill({ color: 0x0f172a, alpha: 0.9 })
              .rect(barX, barY, barW * ratio, barH)
              .fill({ color: hpColor });
            if (token.hpTemp !== null && token.hpTemp > 0) {
              const tempRatio = Math.max(0.08, Math.min(1, token.hpTemp / token.hpMax));
              hpBar
                .rect(barX, barY + barH + 1, barW * tempRatio, 3)
                .fill({ color: 0x38bdf8 });
            }
            container.addChild(hpBar);
          }

          if (token.conditions.length > 0) {
            const badgeX = radius * 0.72;
            const badgeY = -radius * 0.72;
            const condBadge = new Graphics()
              .circle(badgeX, badgeY, 9)
              .fill({ color: 0x4f46e5 })
              .stroke({ width: 2, color: 0x0f172a });
            const condText = new Text({
              text: String(token.conditions.length),
              style: {
                fontFamily: "system-ui, sans-serif",
                fontSize: 10,
                fontWeight: "700",
                fill: 0xffffff,
              },
            });
            condText.anchor.set(0.5);
            condText.x = badgeX;
            condText.y = badgeY;
            container.addChild(condBadge, condText);
          }

          const nameText = new Text({
            text: token.name,
            style: {
              fontFamily: "system-ui, sans-serif",
              fontSize: Math.max(11, Math.min(14, Math.floor(sc.gridPx * 0.2))),
              fontWeight: "600",
              fill: 0xffffff,
              stroke: { color: 0x000000, width: 3 },
            },
          });
          nameText.anchor.set(0.5, 0);
          nameText.y = radius + 4;
          container.addChild(nameText);

          tokensLayer.addChild(container);
          tokenNodes.set(token.id, container);
        }
      }

      // Линейка дистанции (в D&D 5e по диагонали 1 клетка = 5 фт)
      const rulerGfx = new Graphics();
      const rulerLabel = new Text({
        text: "",
        style: {
          fontFamily: "system-ui, sans-serif",
          fontSize: 14,
          fontWeight: "700",
          fill: 0xffffff,
          stroke: { color: 0x090b10, width: 4 },
        },
      });
      rulerLabel.anchor.set(0.5, 1);
      rulerLayer.addChild(rulerGfx, rulerLabel);
      rulerLayer.visible = false;

      function updateRuler(x1: number, y1: number, x2: number, y2: number) {
        const sc = sceneRef.current;
        if (!sc) return;
        const c1x = Math.floor(x1 / sc.gridPx);
        const c1y = Math.floor(y1 / sc.gridPx);
        const c2x = Math.floor(x2 / sc.gridPx);
        const c2y = Math.floor(y2 / sc.gridPx);
        const cells = Math.max(Math.abs(c2x - c1x), Math.abs(c2y - c1y));
        const feet = cells * 5;

        rulerLayer.visible = true;
        rulerGfx.clear();
        rulerGfx
          .rect(c1x * sc.gridPx, c1y * sc.gridPx, sc.gridPx, sc.gridPx)
          .fill({ color: 0xc084fc, alpha: 0.14 })
          .stroke({ width: 1.5, color: 0xc084fc, alpha: 0.45 })
          .rect(c2x * sc.gridPx, c2y * sc.gridPx, sc.gridPx, sc.gridPx)
          .fill({ color: 0xf472b6, alpha: 0.18 })
          .stroke({ width: 1.5, color: 0xf472b6, alpha: 0.55 })
          .moveTo(x1, y1)
          .lineTo(x2, y2)
          .stroke({ width: 3, color: 0xc084fc, alpha: 0.95 })
          .circle(x1, y1, 5)
          .fill({ color: 0xc084fc })
          .circle(x2, y2, 6)
          .fill({ color: 0xf472b6 });

        rulerLabel.text = `${feet} фт (${cells} кл.)`;
        rulerLabel.x = (x1 + x2) / 2;
        rulerLabel.y = (y1 + y2) / 2 - 8;
      }

      function clearToolPreview() {
        if (drag?.kind === "token") redrawTokens();
        drag = null;
        fogPreviewGfx.clear();
        rulerLayer.visible = false;
        templatePreviewLayer.visible = false;
        redrawFog();
      }

      function drawFogBrushHover(wx: number, wy: number) {
        fogPreviewGfx.clear();
        const sc = sceneRef.current;
        if (!sc) return;
        const size = Math.max(1, fogBrushSizeRef.current);
        const cx = Math.floor(wx / sc.gridPx);
        const cy = Math.floor(wy / sc.gridPx);
        if (cx < 0 || cx >= sc.widthCells || cy < 0 || cy >= sc.heightCells) return;

        const startOff = -Math.floor((size - 1) / 2);
        const minX = clampCell(cx + startOff, sc.widthCells);
        const minY = clampCell(cy + startOff, sc.heightCells);
        const maxX = clampCell(cx + startOff + size - 1, sc.widthCells);
        const maxY = clampCell(cy + startOff + size - 1, sc.heightCells);
        const color = toolRef.current === "fog-hide" ? 0xfbbf24 : 0x4ade80;

        fogPreviewGfx
          .rect(
            minX * sc.gridPx,
            minY * sc.gridPx,
            (maxX - minX + 1) * sc.gridPx,
            (maxY - minY + 1) * sc.gridPx
          )
          .fill({ color, alpha: 0.14 })
          .stroke({ width: 2, color, alpha: 0.85 });
      }

      function spawnPing(ping: MapPingEvent) {
        const sc = sceneRef.current;
        if (!sc || sc.id !== ping.sceneId) return;
        const gfx = new Graphics();
        const label = new Text({
          text: ping.userName,
          style: {
            fontFamily: "system-ui, sans-serif",
            fontSize: 12,
            fontWeight: "600",
            fill: 0xffffff,
            stroke: { color: 0x000000, width: 3 },
          },
        });
        label.anchor.set(0.5, 1);
        pingsLayer.addChild(gfx, label);
        activePings.push({
          gfx,
          label,
          x: ping.xCells * sc.gridPx,
          y: ping.yCells * sc.gridPx,
          color: parseHex(ping.color, 0x38bdf8),
          age: 0,
          duration: 1.8,
        });
      }

      app.ticker.add((ticker) => {
        const dt = ticker.deltaMS / 1000;
        for (let i = activePings.length - 1; i >= 0; i--) {
          const p = activePings[i];
          p.age += dt;
          const t = p.age / p.duration;
          if (t >= 1) {
            pingsLayer.removeChild(p.gfx, p.label);
            p.gfx.destroy();
            p.label.destroy();
            activePings.splice(i, 1);
            continue;
          }
          const radius = 10 + t * 75;
          const alpha = 1 - t;
          p.gfx.clear();
          p.gfx
            .circle(p.x, p.y, radius)
            .stroke({ width: 4, color: p.color, alpha })
            .circle(p.x, p.y, 6)
            .fill({ color: p.color, alpha });
          p.label.x = p.x;
          p.label.y = p.y - 12;
          p.label.alpha = alpha;
        }
      });

      // --- Обработка ввода ---

      type DragMode =
        | { kind: "pan"; menuToken?: string; startX: number; startY: number; worldX: number; worldY: number }
        | { kind: "token"; token: TokenView; offsetX: number; offsetY: number }
        | { kind: "ruler"; startX: number; startY: number }
        | { kind: "template"; x1: number; y1: number; x2: number; y2: number }
        | {
            kind: "fog-brush";
            mode: "add" | "remove";
            touched: Set<string>;
            preview: Set<string>;
          }
        | {
            kind: "fog-rect";
            mode: "add" | "remove";
            startX: number;
            startY: number;
            endX: number;
            endY: number;
            baseFog: Set<string>;
          }
        | null;

      let drag: DragMode = null;

      function screenToWorld(clientX: number, clientY: number) {
        const rect = app.canvas.getBoundingClientRect();
        const sx = clientX - rect.left;
        const sy = clientY - rect.top;
        return {
          x: (sx - world.x) / world.scale.x,
          y: (sy - world.y) / world.scale.y,
        };
      }

      function hitToken(wx: number, wy: number): TokenView | null {
        const sc = sceneRef.current;
        if (!sc) return null;
        for (let i = tokensRef.current.length - 1; i >= 0; i--) {
          const t = tokensRef.current[i];
          const x0 = t.x * sc.gridPx;
          const y0 = t.y * sc.gridPx;
          const sizePx = t.sizeCells * sc.gridPx;
          if (wx >= x0 && wx <= x0 + sizePx && wy >= y0 && wy <= y0 + sizePx) {
            return t;
          }
        }
        return null;
      }

      function applyFogBrush(wx: number, wy: number) {
        if (!drag || drag.kind !== "fog-brush") return;
        const sc = sceneRef.current;
        if (!sc) return;
        const cx = Math.floor(wx / sc.gridPx);
        const cy = Math.floor(wy / sc.gridPx);
        const size = Math.max(1, fogBrushSizeRef.current);
        const startOff = -Math.floor((size - 1) / 2);

        let changed = false;
        for (let dx = 0; dx < size; dx++) {
          for (let dy = 0; dy < size; dy++) {
            const nx = cx + startOff + dx;
            const ny = cy + startOff + dy;
            if (nx < 0 || nx >= sc.widthCells || ny < 0 || ny >= sc.heightCells) continue;
            const key = `${nx},${ny}`;
            if (drag.touched.has(key)) continue;
            drag.touched.add(key);
            if (drag.mode === "add") drag.preview.add(key);
            else drag.preview.delete(key);
            changed = true;
          }
        }
        if (changed) redrawFog(drag.preview);
        drawFogBrushHover(wx, wy);
      }

      function applyFogRect(wx: number, wy: number) {
        if (!drag || drag.kind !== "fog-rect") return;
        const sc = sceneRef.current;
        if (!sc) return;

        drag.endX = clampCell(Math.floor(wx / sc.gridPx), sc.widthCells);
        drag.endY = clampCell(Math.floor(wy / sc.gridPx), sc.heightCells);

        const minX = Math.min(drag.startX, drag.endX);
        const maxX = Math.max(drag.startX, drag.endX);
        const minY = Math.min(drag.startY, drag.endY);
        const maxY = Math.max(drag.startY, drag.endY);

        const preview = new Set(drag.baseFog);
        for (let x = minX; x <= maxX; x++) {
          for (let y = minY; y <= maxY; y++) {
            const key = `${x},${y}`;
            if (drag.mode === "add") preview.add(key);
            else preview.delete(key);
          }
        }
        redrawFog(preview);

        const color = drag.mode === "add" ? 0xfbbf24 : 0x4ade80;
        fogPreviewGfx.clear();
        fogPreviewGfx
          .rect(
            minX * sc.gridPx,
            minY * sc.gridPx,
            (maxX - minX + 1) * sc.gridPx,
            (maxY - minY + 1) * sc.gridPx
          )
          .fill({ color, alpha: 0.16 })
          .stroke({ width: 2.5, color, alpha: 0.92 });
      }

      function updateTemplatePreview() {
        if (!drag || drag.kind !== "template") return;
        const sc = sceneRef.current;
        if (!sc) return;
        const cfg = templateConfigRef.current;
        templatePreviewLayer.visible = true;
        drawTemplateOn(
          previewTplGfx,
          previewTplLabel,
          {
            shape: cfg.shape,
            x1: drag.x1,
            y1: drag.y1,
            x2: drag.x2,
            y2: drag.y2,
            sizeFt: cfg.sizeFt,
            lineWidthFt: cfg.lineWidthFt,
            color: TEMPLATE_COLORS[cfg.shape],
          },
          sc.gridPx
        );
      }

      const onContextMenu = (e: MouseEvent) => e.preventDefault();

      const onWheel = (e: WheelEvent) => {
        e.preventDefault();
        const rect = app.canvas.getBoundingClientRect();
        const sx = e.clientX - rect.left;
        const sy = e.clientY - rect.top;
        const wx = (sx - world.x) / world.scale.x;
        const wy = (sy - world.y) / world.scale.y;

        if (!sceneRef.current || !e.deltaY) return;
        const fit = fitScene(sceneRef.current, app.screen);
        const nextScale = zoomScale(world.scale.x, fit.scale, e.deltaY);
        if (nextScale === world.scale.x) return;
        autoFit = false;
        world.scale.set(nextScale);
        world.x = sx - wx * nextScale;
        world.y = sy - wy * nextScale;
      };

      const onPointerDown = (e: PointerEvent) => {
        const sc = sceneRef.current;
        if (!sc) return;
        const wp = screenToWorld(e.clientX, e.clientY);

        if (e.button === 1 || e.button === 2) {
          drag = {
            kind: "pan",
            menuToken: e.button === 2 && toolRef.current === "select" ? hitToken(wp.x, wp.y)?.id : undefined,
            startX: e.clientX,
            startY: e.clientY,
            worldX: world.x,
            worldY: world.y,
          };
          return;
        }
        if (e.button !== 0) return;

        const currentTool = toolRef.current;

        if (currentTool === "ping") {
          callbacksRef.current.onPing(sc.id, wp.x / sc.gridPx, wp.y / sc.gridPx);
          return;
        }

        if (currentTool === "ruler") {
          drag = { kind: "ruler", startX: wp.x, startY: wp.y };
          updateRuler(wp.x, wp.y, wp.x, wp.y);
          return;
        }

        if (currentTool === "template") {
          const cx = wp.x / sc.gridPx;
          const cy = wp.y / sc.gridPx;
          drag = { kind: "template", x1: cx, y1: cy, x2: cx, y2: cy };
          updateTemplatePreview();
          return;
        }

        if (
          (currentTool === "fog-hide" || currentTool === "fog-reveal") &&
          isGmRef.current
        ) {
          const mode = currentTool === "fog-hide" ? "add" : "remove";
          if (fogShapeRef.current === "rect") {
            const sx = clampCell(Math.floor(wp.x / sc.gridPx), sc.widthCells);
            const sy = clampCell(Math.floor(wp.y / sc.gridPx), sc.heightCells);
            drag = {
              kind: "fog-rect",
              mode,
              startX: sx,
              startY: sy,
              endX: sx,
              endY: sy,
              baseFog: new Set(sc.fogCells),
            };
            applyFogRect(wp.x, wp.y);
          } else {
            drag = {
              kind: "fog-brush",
              mode,
              touched: new Set(),
              preview: new Set(sc.fogCells),
            };
            applyFogBrush(wp.x, wp.y);
          }
          return;
        }

        // Режим "select"
        const hit = hitToken(wp.x, wp.y);
        if (hit) {
          if ((e.shiftKey || e.altKey) && hit.combatantId) {
            const nextTarget =
              targetCombatantIdRef.current === hit.combatantId
                ? null
                : hit.combatantId;
            callbacksRef.current.onSelectTarget(nextTarget);
            return;
          }

          callbacksRef.current.onSelectToken(hit.id);

          if (hit.canMove) {
            const node = tokenNodes.get(hit.id);
            drag = {
              kind: "token",
              token: hit,
              offsetX: node ? wp.x - node.x : 0,
              offsetY: node ? wp.y - node.y : 0,
            };
          }
          return;
        }

        callbacksRef.current.onSelectToken(null);
        drag = {
          kind: "pan",
          startX: e.clientX,
          startY: e.clientY,
          worldX: world.x,
          worldY: world.y,
        };
      };

      const onCanvasPointerMove = (e: PointerEvent) => {
        if (drag) return;
        const sc = sceneRef.current;
        const currentTool = toolRef.current;
        if (
          !sc ||
          !isGmRef.current ||
          (currentTool !== "fog-hide" && currentTool !== "fog-reveal") ||
          fogShapeRef.current !== "brush"
        ) {
          fogPreviewGfx.clear();
          return;
        }
        const wp = screenToWorld(e.clientX, e.clientY);
        drawFogBrushHover(wp.x, wp.y);
      };

      const onCanvasPointerLeave = () => {
        if (drag?.kind === "fog-rect") return;
        fogPreviewGfx.clear();
      };

      const onPointerMove = (e: PointerEvent) => {
        if (!drag) return;
        const sc = sceneRef.current;
        if (!sc) return;

        if (drag.kind === "pan") {
          if (drag.menuToken && Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) < 5) return;
          drag.menuToken = undefined;
          autoFit = false;
          world.x = drag.worldX + (e.clientX - drag.startX);
          world.y = drag.worldY + (e.clientY - drag.startY);
          return;
        }

        const wp = screenToWorld(e.clientX, e.clientY);

        if (drag.kind === "token") {
          const id = drag.token.id;
          if (!tokensRef.current.some(t => t.id === id && t.canMove)) {
            drag = null;
            redrawTokens();
            return;
          }
          const node = tokenNodes.get(id);
          if (node) {
            node.x = wp.x - drag.offsetX;
            node.y = wp.y - drag.offsetY;
          }
          return;
        }

        if (drag.kind === "ruler") {
          updateRuler(drag.startX, drag.startY, wp.x, wp.y);
          return;
        }

        if (drag.kind === "template") {
          const cx = wp.x / sc.gridPx;
          const cy = wp.y / sc.gridPx;
          if (templateConfigRef.current.shape === "circle") {
            // Для круга/сферы перетаскивание двигает центр на нужную точку
            drag.x1 = cx;
            drag.y1 = cy;
            drag.x2 = cx;
            drag.y2 = cy;
          } else {
            drag.x2 = cx;
            drag.y2 = cy;
          }
          updateTemplatePreview();
          return;
        }

        if (drag.kind === "fog-brush") {
          applyFogBrush(wp.x, wp.y);
          return;
        }

        if (drag.kind === "fog-rect") {
          applyFogRect(wp.x, wp.y);
        }
      };

      const onPointerUp = () => {
        const current = drag;
        drag = null;
        if (!current) return;
        const sc = sceneRef.current;
        if (!sc) return;

        if (current.kind === "pan" && current.menuToken) {
          callbacksRef.current.onTokenMenu(current.menuToken, current.startX, current.startY);
          return;
        }

        if (current.kind === "ruler") {
          rulerLayer.visible = false;
          return;
        }

        if (current.kind === "template") {
          templatePreviewLayer.visible = false;
          const cfg = templateConfigRef.current;
          const dist = Math.hypot(current.x2 - current.x1, current.y2 - current.y1);
          const x2 =
            cfg.shape !== "circle" && dist < 0.05 ? current.x1 + 1 : current.x2;
          const y2 =
            cfg.shape !== "circle" && dist < 0.05 ? current.y1 : current.y2;
          callbacksRef.current.onAddTemplate(sc.id, {
            shape: cfg.shape,
            x1: current.x1,
            y1: current.y1,
            x2,
            y2,
            sizeFt: cfg.sizeFt,
            lineWidthFt: cfg.lineWidthFt,
            color: TEMPLATE_COLORS[cfg.shape],
          });
          return;
        }

        if (current.kind === "fog-brush" && current.touched.size > 0) {
          callbacksRef.current.onFogBatch(sc.id, current.mode, [...current.touched]);
          return;
        }

        if (current.kind === "fog-rect") {
          fogPreviewGfx.clear();
          const minX = Math.min(current.startX, current.endX);
          const maxX = Math.max(current.startX, current.endX);
          const minY = Math.min(current.startY, current.endY);
          const maxY = Math.max(current.startY, current.endY);
          const cells: string[] = [];
          for (let x = minX; x <= maxX; x++) {
            for (let y = minY; y <= maxY; y++) {
              cells.push(`${x},${y}`);
            }
          }
          if (cells.length > 0) {
            callbacksRef.current.onFogBatch(sc.id, current.mode, cells);
          }
          return;
        }

        if (current.kind === "token") {
          if (!tokensRef.current.some(t => t.id === current.token.id && t.canMove)) {
            redrawTokens();
            return;
          }
          const node = tokenNodes.get(current.token.id);
          if (!node) return;
          const sizePx = current.token.sizeCells * sc.gridPx;
          const targetX = Math.round((node.x - sizePx / 2) / sc.gridPx);
          const targetY = Math.round((node.y - sizePx / 2) / sc.gridPx);
          const clampedX = Math.max(
            0,
            Math.min(Math.max(0, sc.widthCells - current.token.sizeCells), targetX)
          );
          const clampedY = Math.max(
            0,
            Math.min(Math.max(0, sc.heightCells - current.token.sizeCells), targetY)
          );

          node.x = clampedX * sc.gridPx + sizePx / 2;
          node.y = clampedY * sc.gridPx + sizePx / 2;

          if (clampedX !== current.token.x || clampedY !== current.token.y) {
            callbacksRef.current.onMoveToken(current.token.id, clampedX, clampedY);
          }
        }
      };

      // Pixi меняет размер холста при разворачивании окна. Пока камера не сдвинута
      // вручную, сохраняем всю сцену в кадре даже при смене ширины боковой панели.
      const fitAfterResize = () => { if (autoFit) centerView(); };
      app.renderer.on("resize", fitAfterResize);
      window.addEventListener("pointercancel", clearToolPreview);
      window.addEventListener("blur", clearToolPreview);
      app.canvas.addEventListener("contextmenu", onContextMenu);
      app.canvas.addEventListener("wheel", onWheel, { passive: false });
      app.canvas.addEventListener("pointerdown", onPointerDown);
      app.canvas.addEventListener("pointermove", onCanvasPointerMove);
      app.canvas.addEventListener("pointerleave", onCanvasPointerLeave);
      window.addEventListener("pointermove", onPointerMove);
      window.addEventListener("pointerup", onPointerUp);

      cleanupListeners = () => {
        app.renderer.off("resize", fitAfterResize);
        window.removeEventListener("pointercancel", clearToolPreview);
        window.removeEventListener("blur", clearToolPreview);
        app.canvas.removeEventListener("contextmenu", onContextMenu);
        app.canvas.removeEventListener("wheel", onWheel);
        app.canvas.removeEventListener("pointerdown", onPointerDown);
        app.canvas.removeEventListener("pointermove", onCanvasPointerMove);
        app.canvas.removeEventListener("pointerleave", onCanvasPointerLeave);
        window.removeEventListener("pointermove", onPointerMove);
        window.removeEventListener("pointerup", onPointerUp);
      };

      apiRef.current = {
        redrawScene,
        redrawTokens,
        redrawFog,
        redrawTemplates,
        clearToolPreview,
        centerView,
        fitAfterResize,
        spawnPing,
      };

      redrawScene();
      redrawTemplates();
      redrawFog();
      redrawTokens();
      if (sceneRef.current) {
        centerView();
        lastCenteredSceneIdRef.current = sceneRef.current.id;
      }
    })();

    return () => {
      cancelled = true;
      cleanupListeners();
      cleanupTextures();
      apiRef.current = null;
      if (initialized) {
        app.destroy(true, { children: true });
      }
    };
  }, []);

  useEffect(() => {
    const api = apiRef.current;
    if (!api) return;
    api.redrawScene();
    api.redrawFog();
    if (scene && lastCenteredSceneIdRef.current !== scene.id) {
      api.centerView();
      lastCenteredSceneIdRef.current = scene.id;
    }
  }, [scene, isGm]);

  useEffect(() => {
    apiRef.current?.fitAfterResize();
  }, [scene?.widthCells, scene?.heightCells, scene?.gridPx]);

  useEffect(() => {
    apiRef.current?.redrawTokens();
  }, [tokens, selectedTokenId, targetCombatantId, activeCombatantId, scene?.gridPx, areaTargets]);

  useEffect(() => {
    apiRef.current?.redrawTemplates();
  }, [placedTemplates, scene?.gridPx]);

  useEffect(() => {
    apiRef.current?.clearToolPreview();
  }, [tool, fogShape, fogBrushSize, scene?.id]);

  useEffect(() => {
    if (resetSignal > 0) apiRef.current?.centerView();
  }, [resetSignal]);

  useEffect(() => {
    if (incomingPing) apiRef.current?.spawnPing(incomingPing.ping);
  }, [incomingPing]);

  return (
    <div ref={hostRef} className={`map-stage map-tool--${tool}`}>
      {!scene && (
        <div className="map-empty">
          {isGm
            ? "Активной сцены пока нет. Открой плавающее окно «Сцены» и создай первую карту."
            : "Мастер ещё не активировал сцену."}
        </div>
      )}
    </div>
  );
}
