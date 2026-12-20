import { useEffect, useRef } from "react";
import {
  Application,
  Container,
  Graphics,
  ImageSource,
  Sprite,
  Text,
  Texture,
} from "pixi.js";
import type { MapPingEvent, MapTool, SceneView, TokenView } from "../../src/types/map";

type Props = {
  scene: SceneView | null;
  tokens: TokenView[];
  isGm: boolean;
  tool: MapTool;
  selectedTokenId: string | null;
  resetSignal: number;
  incomingPing: { seq: number; ping: MapPingEvent } | null;
  onSelectToken: (tokenId: string | null) => void;
  onMoveToken: (tokenId: string, x: number, y: number) => void;
  onFogBatch: (sceneId: string, mode: "add" | "remove", cells: string[]) => void;
  onPing: (sceneId: string, xCells: number, yCells: number) => void;
  activeCombatantId: string | null;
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

export function MapCanvas({
  scene,
  tokens,
  isGm,
  tool,
  selectedTokenId,
  resetSignal,
  incomingPing,
  onSelectToken,
  onMoveToken,
  onFogBatch,
  onPing,
  activeCombatantId
}: Props) {
  const hostRef = useRef<HTMLDivElement | null>(null);

  // Рефы позволяют не пересоздавать Pixi Application при каждом обновлении пропсов
  const sceneRef = useRef<SceneView | null>(scene);
  const tokensRef = useRef<TokenView[]>(tokens);
  const isGmRef = useRef(isGm);
  const toolRef = useRef<MapTool>(tool);
  const selectedIdRef = useRef<string | null>(selectedTokenId);
  const activeCombatantIdRef = useRef<string | null>(activeCombatantId);
  activeCombatantIdRef.current = activeCombatantId;
  const callbacksRef = useRef({ onSelectToken, onMoveToken, onFogBatch, onPing });

  sceneRef.current = scene;
  tokensRef.current = tokens;
  isGmRef.current = isGm;
  toolRef.current = tool;
  selectedIdRef.current = selectedTokenId;
  callbacksRef.current = { onSelectToken, onMoveToken, onFogBatch, onPing };

  // Ссылка на функции перерисовки, создаваемые внутри эффекта инициализации Pixi
  const apiRef = useRef<{
    redrawScene: () => void;
    redrawTokens: () => void;
    redrawFog: (previewSet?: Set<string>) => void;
    centerView: () => void;
    spawnPing: (ping: MapPingEvent) => void;
  } | null>(null);

  // Для автоматического центрирования только при смене сцены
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

      // Защита от двойного монтирования в React StrictMode:
      // если компонент размонтировался, пока шёл app.init(), сразу уничтожаем инстанс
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
      const tokensLayer = new Container();
      const fogLayer = new Graphics();
      const rulerLayer = new Container();
      const pingsLayer = new Container();

      world.addChild(bgLayer, gridLayer, tokensLayer, fogLayer, rulerLayer, pingsLayer);
      app.stage.addChild(world);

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

      // Массив активных контейнеров токенов для быстрого hit-test при клике
      const tokenNodes = new Map<string, Container>();
      const activePings: ActivePing[] = [];

      function centerView() {
        const sc = sceneRef.current;
        if (!sc) return;
        const mapW = sc.widthCells * sc.gridPx;
        const mapH = sc.heightCells * sc.gridPx;
        const viewW = Math.max(100, app.screen.width);
        const viewH = Math.max(100, app.screen.height);
        const scale = Math.min(1.25, Math.max(0.28, Math.min((viewW - 120) / mapW, (viewH - 140) / mapH)));
        world.scale.set(scale);
        world.x = (viewW - mapW * scale) / 2;
        world.y = (viewH - mapH * scale) / 2;
      }

      function redrawScene() {
        bgLayer.removeChildren().forEach((c) => c.destroy({ children: true }));
        gridLayer.clear();

        const sc = sceneRef.current;
        if (!sc) return;

        const mapW = sc.widthCells * sc.gridPx;
        const mapH = sc.heightCells * sc.gridPx;

        // Подложка поля (работает и без фоновой картинки)
        const base = new Graphics().rect(0, 0, mapW, mapH).fill({ color: 0x131824 });
        bgLayer.addChild(base);

        if (sc.backgroundUrl) {
          const tex = requestTexture(sc.backgroundUrl, redrawScene);
          if (tex) {
            const sprite = new Sprite(tex);
            sprite.width = mapW;
            sprite.height = mapH;
            bgLayer.addChild(sprite);
          }
        }

        // Вертикальные и горизонтальные линии сетки (PixiJS v8 API)
        for (let x = 0; x <= sc.widthCells; x++) {
          gridLayer.moveTo(x * sc.gridPx, 0).lineTo(x * sc.gridPx, mapH);
        }
        for (let y = 0; y <= sc.heightCells; y++) {
          gridLayer.moveTo(0, y * sc.gridPx).lineTo(mapW, y * sc.gridPx);
        }
        gridLayer.stroke({ width: 1, color: 0x94a3b8, alpha: 0.22 });

        // Внешняя рамка карты
        gridLayer.rect(0, 0, mapW, mapH).stroke({ width: 3, color: 0x475569, alpha: 0.8 });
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

        // GM видит сквозь туман, игроки видят сплошную темноту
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

          const container = new Container();
          container.x = token.x * sc.gridPx + sizePx / 2;
          container.y = token.y * sc.gridPx + sizePx / 2;
          container.alpha = token.isHidden ? 0.55 : 1;

          // Тень и кольцо выделения
          const base = new Graphics();
          base.circle(0, 3, radius).fill({ color: 0x000000, alpha: 0.35 });
          if (isSelected) {
            base.circle(0, 0, radius + 6).stroke({ width: 3, color: 0xa78bfa, alpha: 0.95 });
          }
          if (isActiveTurn) {
            base
              .circle(0, 0, radius + 12)
              .fill({ color: 0xfbbf24, alpha: 0.16 })
              .circle(0, 0, radius + 10)
              .stroke({ width: 3.5, color: 0xfbbf24, alpha: 0.95 });
          }
          base.circle(0, 0, radius).fill({ color: 0x1e2433 });
          container.addChild(base);

          // Портрет внутри круглой маски (или инициалы, если URL пуст/не загружен)
          let hasPortrait = false;
          if (token.imageUrl) {
            const tex = requestTexture(token.imageUrl, redrawTokens);
            if (tex) {
              const sprite = new Sprite(tex);
              const coverScale = Math.max((radius * 2) / tex.width, (radius * 2) / tex.height);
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

          // Цветная рамка фракции поверх портрета
          const ring = new Graphics()
            .circle(0, 0, radius)
            .stroke({ width: Math.max(3, sc.gridPx * 0.055), color: borderColor });
          container.addChild(ring);

          // Полоса HP (только если сервер прислал числа — т.е. GM или свой PC)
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

          // Подпись имени под токеном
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

      // Линейка дистанции (в D&D 5e по диагонали клетка считается как 1 клетка = 5 фт)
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

      // Анимация расходящихся колец пинга через Pixi ticker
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

      // --- Обработка ввода (DOM-события над canvas) ---

      type DragMode =
        | { kind: "pan"; startX: number; startY: number; worldX: number; worldY: number }
        | { kind: "token"; token: TokenView; offsetX: number; offsetY: number }
        | { kind: "ruler"; startX: number; startY: number }
        | { kind: "fog"; mode: "add" | "remove"; touched: Set<string>; preview: Set<string> }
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
        // Проверяем с конца массива (верхние токены в приоритете)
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
        if (!drag || drag.kind !== "fog") return;
        const sc = sceneRef.current;
        if (!sc) return;
        const cx = Math.floor(wx / sc.gridPx);
        const cy = Math.floor(wy / sc.gridPx);
        if (cx < 0 || cx >= sc.widthCells || cy < 0 || cy >= sc.heightCells) return;
        const key = `${cx},${cy}`;
        if (drag.touched.has(key)) return;
        drag.touched.add(key);
        if (drag.mode === "add") drag.preview.add(key);
        else drag.preview.delete(key);
        redrawFog(drag.preview);
      }

      const onContextMenu = (e: MouseEvent) => e.preventDefault();

      const onWheel = (e: WheelEvent) => {
        e.preventDefault();
        const rect = app.canvas.getBoundingClientRect();
        const sx = e.clientX - rect.left;
        const sy = e.clientY - rect.top;
        const wx = (sx - world.x) / world.scale.x;
        const wy = (sy - world.y) / world.scale.y;

        const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
        const nextScale = Math.min(3, Math.max(0.25, world.scale.x * factor));
        world.scale.set(nextScale);
        world.x = sx - wx * nextScale;
        world.y = sy - wy * nextScale;
      };

      const onPointerDown = (e: PointerEvent) => {
        const sc = sceneRef.current;
        if (!sc) return;
        const wp = screenToWorld(e.clientX, e.clientY);

        // Панорамирование по ПКМ или СКМ в любом режиме
        if (e.button === 1 || e.button === 2) {
          drag = { kind: "pan", startX: e.clientX, startY: e.clientY, worldX: world.x, worldY: world.y };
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

        if ((currentTool === "fog-hide" || currentTool === "fog-reveal") && isGmRef.current) {
          const mode = currentTool === "fog-hide" ? "add" : "remove";
          drag = { kind: "fog", mode, touched: new Set(), preview: new Set(sc.fogCells) };
          applyFogBrush(wp.x, wp.y);
          return;
        }

        // Режим "select": либо двигаем токен, либо панорамируем карту
        const hit = hitToken(wp.x, wp.y);
        if (hit) {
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
        drag = { kind: "pan", startX: e.clientX, startY: e.clientY, worldX: world.x, worldY: world.y };
      };

      const onPointerMove = (e: PointerEvent) => {
        if (!drag) return;
        const sc = sceneRef.current;
        if (!sc) return;

        if (drag.kind === "pan") {
          world.x = drag.worldX + (e.clientX - drag.startX);
          world.y = drag.worldY + (e.clientY - drag.startY);
          return;
        }

        const wp = screenToWorld(e.clientX, e.clientY);

        if (drag.kind === "token") {
          const node = tokenNodes.get(drag.token.id);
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

        if (drag.kind === "fog") {
          applyFogBrush(wp.x, wp.y);
        }
      };

      const onPointerUp = () => {
        const current = drag;
        drag = null;
        if (!current) return;
        const sc = sceneRef.current;
        if (!sc) return;

        if (current.kind === "ruler") {
          rulerLayer.visible = false;
          return;
        }

        if (current.kind === "fog" && current.touched.size > 0) {
          callbacksRef.current.onFogBatch(sc.id, current.mode, [...current.touched]);
          return;
        }

        if (current.kind === "token") {
          const node = tokenNodes.get(current.token.id);
          if (!node) return;
          const sizePx = current.token.sizeCells * sc.gridPx;
          // Привязываем центр перетащенного токена к ближайшей клетке сетки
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

      app.canvas.addEventListener("contextmenu", onContextMenu);
      app.canvas.addEventListener("wheel", onWheel, { passive: false });
      app.canvas.addEventListener("pointerdown", onPointerDown);
      window.addEventListener("pointermove", onPointerMove);
      window.addEventListener("pointerup", onPointerUp);

      cleanupListeners = () => {
        app.canvas.removeEventListener("contextmenu", onContextMenu);
        app.canvas.removeEventListener("wheel", onWheel);
        app.canvas.removeEventListener("pointerdown", onPointerDown);
        window.removeEventListener("pointermove", onPointerMove);
        window.removeEventListener("pointerup", onPointerUp);
      };

      apiRef.current = { redrawScene, redrawTokens, redrawFog, centerView, spawnPing };

      redrawScene();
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

  // Перерисовка сцены и тумана при изменениях с сервера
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

  // Перерисовка токенов при перемещении, выделении или смене HP
  useEffect(() => {
    apiRef.current?.redrawTokens();
  }, [tokens, selectedTokenId, activeCombatantId, scene?.gridPx]);

  useEffect(() => {
    if (resetSignal > 0) apiRef.current?.centerView();
  }, [resetSignal]);

  useEffect(() => {
    if (incomingPing) apiRef.current?.spawnPing(incomingPing.ping);
  }, [incomingPing]);

  return (
    <div
      ref={hostRef}
      className={`map-stage map-tool--${tool}`}
    >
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