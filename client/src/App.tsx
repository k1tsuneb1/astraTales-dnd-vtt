import { useEffect, useRef, useState } from "react";
import { io, type Socket } from "socket.io-client";
import { CharacterSheet } from "./CharacterSheet";
import { CombatTracker } from "./CombatTracker";
import { FloatingPanel } from "./FloatingPanel";
import { MapCanvas } from "./MapCanvas";
import { ScenePanel } from "./ScenePanel";
import type { CombatStateView } from "../../src/types/combat";
import type { RollResult } from "../../src/types/dice";
import type { ActorView } from "../../src/types/dnd";
import type {
  AttackOutcome,
  ClientToServerEvents,
  CombatLogEntry,
  RollAck,
  RollCreateMeta,
  ServerToClientEvents,
  SessionUser,
} from "../../src/types/events";
import type {
  FogShape,
  MapPingEvent,
  MapStateView,
  MapTool,
  PlacedTemplate,
  TemplateConfig,
  TemplateShape,
} from "../../src/types/map";

type TypedSocket = Socket<ServerToClientEvents, ClientToServerEvents>;
type PanelId = "chat" | "combat" | "sheets" | "scenes";

type DevSetup = {
  campaignId: string;
  gm: { id: string; name: string; role: "gm" };
  player: { id: string; name: string; role: "player" };
};

type SavedLayout = {
  openPanels: Record<PanelId, boolean>;
  panelOrder: PanelId[];
};

const STORAGE_KEY = "astratales_dev_setup";
const LAYOUT_STORAGE_KEY = "astratales:layout:v1";
const ALL_PANEL_IDS: PanelId[] = ["chat", "combat", "sheets", "scenes"];
const DEFAULT_OPEN_PANELS: Record<PanelId, boolean> = {
  chat: true,
  combat: false,
  sheets: false,
  scenes: true,
};
const DEFAULT_PANEL_ORDER: PanelId[] = ["sheets", "combat", "scenes", "chat"];

const QUICK_ROLLS = ["1d20", "2d20kh1", "2d20kl1", "2d6+4", "1d8+3"];
const TEMPLATE_SIZE_PRESETS = [10, 15, 20, 30, 60];
const FOG_BRUSH_SIZES = [1, 2, 3, 5];

const OUTCOME_META: Record<
  AttackOutcome,
  { text: string; className: string }
> = {
  crit: { text: "КРИТ!", className: "outcome-badge outcome-badge--crit" },
  hit: { text: "Попадание", className: "outcome-badge outcome-badge--hit" },
  miss: { text: "Промах", className: "outcome-badge outcome-badge--miss" },
  fumble: {
    text: "Фамбл (1)",
    className: "outcome-badge outcome-badge--fumble",
  },
  unknown: {
    text: "Без AC",
    className: "outcome-badge outcome-badge--unknown",
  },
};

function loadSetup(): DevSetup | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as DevSetup) : null;
  } catch {
    return null;
  }
}

function loadLayout(): SavedLayout {
  const fallback: SavedLayout = {
    openPanels: { ...DEFAULT_OPEN_PANELS },
    panelOrder: [...DEFAULT_PANEL_ORDER],
  };
  try {
    const raw = localStorage.getItem(LAYOUT_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<SavedLayout>;

    const openPanels = { ...DEFAULT_OPEN_PANELS };
    if (parsed.openPanels && typeof parsed.openPanels === "object") {
      for (const id of ALL_PANEL_IDS) {
        if (typeof parsed.openPanels[id] === "boolean") {
          openPanels[id] = parsed.openPanels[id];
        }
      }
    }

    const order: PanelId[] = [];
    if (Array.isArray(parsed.panelOrder)) {
      for (const id of parsed.panelOrder) {
        if (ALL_PANEL_IDS.includes(id) && !order.includes(id)) {
          order.push(id);
        }
      }
    }
    for (const id of DEFAULT_PANEL_ORDER) {
      if (!order.includes(id)) order.push(id);
    }

    return { openPanels, panelOrder: order };
  } catch {
    return fallback;
  }
}

function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString("ru-RU", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function renderBreakdown(result: RollResult) {
  return result.terms.map((term, i) => {
    const prefix =
      i === 0
        ? term.sign === -1
          ? "-"
          : ""
        : term.sign === -1
          ? " - "
          : " + ";

    if (term.kind === "flat") {
      return (
        <span key={i}>
          {prefix}
          {term.value}
        </span>
      );
    }

    return (
      <span key={i}>
        {prefix}[
        {term.rolls.map((die, j) => (
          <span
            key={j}
            className={die.kept ? "die die--kept" : "die die--dropped"}
          >
            {die.value}
          </span>
        ))}
        ]
      </span>
    );
  });
}

export function App() {
  const [setup, setSetup] = useState<DevSetup | null>(() => loadSetup());
  const [currentUser, setCurrentUser] = useState<SessionUser | null>(null);

  const [connected, setConnected] = useState(false);
  const [connError, setConnError] = useState<string | null>(null);
  const [entries, setEntries] = useState<CombatLogEntry[]>([]);
  const [combatState, setCombatState] = useState<CombatStateView | null>(null);
  const [actors, setActors] = useState<ActorView[]>([]);
  const [mapState, setMapState] = useState<MapStateView | null>(null);

  // Состояние инструментов карты и выбора цели
  const [tool, setTool] = useState<MapTool>("select");
  const [selectedTokenId, setSelectedTokenId] = useState<string | null>(null);
  const [targetCombatantId, setTargetCombatantId] = useState<string | null>(null);
  const [fogShape, setFogShape] = useState<FogShape>("brush");
  const [fogBrushSize, setFogBrushSize] = useState<number>(1);
  const [templateConfig, setTemplateConfig] = useState<TemplateConfig>({
    shape: "circle",
    sizeFt: 20,
    lineWidthFt: 5,
  });
  const [placedTemplates, setPlacedTemplates] = useState<PlacedTemplate[]>([]);
  const [resetSignal, setResetSignal] = useState(0);
  const [incomingPing, setIncomingPing] = useState<{
    seq: number;
    ping: MapPingEvent;
  } | null>(null);

  // Плавающие окна: восстанавливаем состояние из localStorage
  const [initialLayout] = useState<SavedLayout>(() => loadLayout());
  const [openPanels, setOpenPanels] = useState<Record<PanelId, boolean>>(
    initialLayout.openPanels
  );
  const [panelOrder, setPanelOrder] = useState<PanelId[]>(
    initialLayout.panelOrder
  );

  // Форма бросков
  const [expression, setExpression] = useState("1d20+5");
  const [label, setLabel] = useState("Атака");
  const [isSecret, setIsSecret] = useState(false);
  const [rollError, setRollError] = useState<string | null>(null);
  const [isSending, setIsSending] = useState(false);
  const [appliedDamage, setAppliedDamage] = useState<Record<string, string>>({});

  const socketRef = useRef<TypedSocket | null>(null);
  const logEndRef = useRef<HTMLDivElement | null>(null);
  const pingSeqRef = useRef(0);

  useEffect(() => {
    try {
      localStorage.setItem(
        LAYOUT_STORAGE_KEY,
        JSON.stringify({ openPanels, panelOrder })
      );
    } catch {
      // Игнорируем переполнение/запрет localStorage
    }
  }, [openPanels, panelOrder]);

  useEffect(() => {
    if (!currentUser) return;

    const socket: TypedSocket = io({ auth: { userId: currentUser.id } });
    socketRef.current = socket;

    socket.on("connect", () => {
      setConnected(true);
      setConnError(null);
    });
    socket.on("disconnect", () => setConnected(false));
    socket.on("connect_error", (err) => {
      setConnected(false);
      setConnError(err.message);
    });

    socket.on("log:history", (history) => setEntries(history));
    socket.on("log:new", (entry) => setEntries((prev) => [...prev, entry]));
    socket.on("combat:state", (state) => setCombatState(state));
    socket.on("actors:state", (list) => setActors(list));
    socket.on("map:state", (state) => setMapState(state));
    socket.on("map:ping", (ping) => {
      pingSeqRef.current += 1;
      setIncomingPing({ seq: pingSeqRef.current, ping });
    });

    return () => {
      socket.close();
      socketRef.current = null;
      setConnected(false);
    };
  }, [currentUser]);

  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [entries, openPanels.chat]);

  // Сбрасываем выбранную цель, если она исчезла из трекера боя
  useEffect(() => {
    if (
      targetCombatantId &&
      combatState &&
      !combatState.combatants.some((c) => c.id === targetCombatantId)
    ) {
      setTargetCombatantId(null);
    }
  }, [combatState, targetCombatantId]);

  // Очищаем локальные шаблоны областей при смене активной сцены
  const activeSceneId = mapState?.activeSceneId ?? null;
  useEffect(() => {
    setPlacedTemplates([]);
  }, [activeSceneId]);

  function focusPanel(id: PanelId) {
    setPanelOrder((prev) => [...prev.filter((p) => p !== id), id]);
  }

  function togglePanel(id: PanelId) {
    setOpenPanels((prev) => {
      const nextOpen = !prev[id];
      if (nextOpen) focusPanel(id);
      return { ...prev, [id]: nextOpen };
    });
  }

  function zIndexOf(id: PanelId): number {
    return 30 + panelOrder.indexOf(id);
  }

  async function handleCreateCampaign() {
    setConnError(null);
    try {
      const res = await fetch("/api/dev/setup", { method: "POST" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as DevSetup;
      localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
      setSetup(data);
    } catch (err) {
      setConnError(err instanceof Error ? err.message : "Сервер недоступен");
    }
  }

  function handleEnter(
    user: DevSetup["gm"] | DevSetup["player"],
    campaignId: string
  ) {
    setEntries([]);
    setCombatState(null);
    setActors([]);
    setMapState(null);
    setTool("select");
    setSelectedTokenId(null);
    setTargetCombatantId(null);
    setPlacedTemplates([]);
    setAppliedDamage({});
    setRollError(null);
    setConnError(null);
    setIsSecret(false);
    setCurrentUser({ id: user.id, campaignId, name: user.name, role: user.role });
  }

  function handleLeave() {
    setCurrentUser(null);
    setEntries([]);
    setCombatState(null);
    setActors([]);
    setMapState(null);
    setSelectedTokenId(null);
    setTargetCombatantId(null);
    setPlacedTemplates([]);
    setAppliedDamage({});
    setIsSecret(false);
    setRollError(null);
    setConnError(null);
  }

  async function sendFogBatch(
    sceneId: string,
    mode: "add" | "remove",
    cells: string[]
  ) {
    const socket = socketRef.current;
    if (!socket || !connected || cells.length === 0) return;
    // Серверная схема принимает до 2500 клеток за один вызов scene:fog
    const CHUNK = 2000;
    for (let i = 0; i < cells.length; i += CHUNK) {
      const slice = cells.slice(i, i + CHUNK);
      try {
        await socket
          .timeout(4000)
          .emitWithAck("scene:fog", { sceneId, mode, cells: slice });
      } catch {
        break;
      }
    }
  }

  async function handleRoll() {
    const socket = socketRef.current;
    if (!socket || !connected || isSending) return;
    setRollError(null);
    setIsSending(true);
    try {
      const ack = await socket.timeout(3000).emitWithAck("roll:create", {
        expression,
        label,
        isSecret: currentUser?.role === "gm" && isSecret,
      });
      if (!ack.ok) setRollError(ack.error);
    } catch {
      setRollError("Нет ответа от сервера");
    } finally {
      setIsSending(false);
    }
  }

  async function sendRollFromSheet(
    rollExpr: string,
    rollLabel: string,
    secretOverride?: boolean,
    meta?: RollCreateMeta
  ): Promise<RollAck | null> {
    const socket = socketRef.current;
    if (!socket || !connected) return null;
    try {
      return await socket.timeout(3000).emitWithAck("roll:create", {
        expression: rollExpr,
        label: rollLabel,
        isSecret: currentUser?.role === "gm" && secretOverride === true,
        ...(meta?.rollKind ? { rollKind: meta.rollKind } : {}),
        ...(meta?.targetCombatantId !== undefined
          ? { targetCombatantId: meta.targetCombatantId }
          : {}),
        ...(meta?.damageType ? { damageType: meta.damageType } : {}),
      });
    } catch {
      return { ok: false, error: "Нет ответа от сервера" };
    }
  }

  async function applyDamageFromLog(
    entryId: string,
    combatantId: string,
    combatantName: string,
    amount: number
  ) {
    const socket = socketRef.current;
    if (!socket || !connected || amount <= 0) return;
    setRollError(null);
    try {
      const ack = await socket.timeout(4000).emitWithAck("combat:hp", {
        combatantId,
        action: { kind: "damage", amount },
      });
      if (!ack.ok) {
        setRollError(ack.error);
        return;
      }
      setAppliedDamage((prev) => ({
        ...prev,
        [entryId]: `−${amount} → ${combatantName}`,
      }));
    } catch {
      setRollError("Нет ответа от сервера");
    }
  }

  if (!currentUser) {
    return (
      <main className="page">
        <section className="card form">
          <h1>AstraTales VTT</h1>
          <p className="muted">
            Создай тестовую кампанию и открой эту страницу в двух вкладках — в
            одной войди как Мастер, в другой как Игрок.
          </p>
          {setup ? (
            <div className="row">
              <button onClick={() => handleEnter(setup.gm, setup.campaignId)}>
                Войти как Мастер
              </button>
              <button
                className="secondary"
                onClick={() => handleEnter(setup.player, setup.campaignId)}
              >
                Войти как Игрок
              </button>
              <span className="spacer" />
              <button className="chip" onClick={handleCreateCampaign}>
                Новая кампания
              </button>
            </div>
          ) : (
            <div className="row">
              <button onClick={handleCreateCampaign}>
                Создать dev-кампанию
              </button>
            </div>
          )}
          {connError && <p className="error">{connError}</p>}
        </section>
      </main>
    );
  }

  const isGm = currentUser.role === "gm";
  const activeScene =
    mapState?.scenes.find((s) => s.id === mapState.activeSceneId) ?? null;
  const combatants = combatState?.combatants ?? [];
  const targetCombatant =
    combatants.find((c) => c.id === targetCombatantId) ?? null;
  const selectedToken =
    mapState?.tokens.find((t) => t.id === selectedTokenId) ?? null;
  const selectedTokenCombatant = selectedToken?.combatantId
    ? combatants.find((c) => c.id === selectedToken.combatantId) ?? null
    : null;
  const isFogTool = isGm && (tool === "fog-hide" || tool === "fog-reveal");

  return (
    <div className="vtt-root">
      {/* Игровое поле на весь экран позади всех окон */}
      <MapCanvas
        scene={activeScene}
        tokens={mapState?.tokens ?? []}
        isGm={isGm}
        tool={tool}
        selectedTokenId={selectedTokenId}
        targetCombatantId={targetCombatantId}
        activeCombatantId={combatState?.activeCombatantId ?? null}
        fogShape={fogShape}
        fogBrushSize={fogBrushSize}
        templateConfig={templateConfig}
        placedTemplates={placedTemplates}
        resetSignal={resetSignal}
        incomingPing={incomingPing}
        onSelectToken={setSelectedTokenId}
        onSelectTarget={setTargetCombatantId}
        onMoveToken={(tokenId, x, y) => {
          void socketRef.current?.emitWithAck("token:move", { tokenId, x, y });
        }}
        onFogBatch={(sceneId, mode, cells) => {
          void sendFogBatch(sceneId, mode, cells);
        }}
        onPing={(sceneId, xCells, yCells) => {
          void socketRef.current?.emitWithAck("map:ping", {
            sceneId,
            xCells,
            yCells,
          });
        }}
        onAddTemplate={(tpl) => setPlacedTemplates((prev) => [...prev, tpl])}
      />

      {/* Плавающая верхняя панель */}
      <header className="top-bar">
        <strong>AstraTales VTT</strong>
        <span className={`badge ${isGm ? "badge--gm" : ""}`}>
          {currentUser.name} ({currentUser.role.toUpperCase()})
        </span>
        <span className={`badge ${connected ? "badge--online" : "badge--offline"}`}>
          {connected ? "online" : "offline"}
        </span>
        {targetCombatant && (
          <button
            type="button"
            className="chip chip--danger"
            onClick={() => setTargetCombatantId(null)}
            title="Нажми, чтобы снять выбранную цель"
          >
            Цель: {targetCombatant.name}
            {targetCombatant.ac !== null ? ` (AC ${targetCombatant.ac})` : ""} ×
          </button>
        )}
        <span className="spacer" />
        <button
          type="button"
          className={openPanels.scenes ? "chip chip--primary" : "chip"}
          onClick={() => togglePanel("scenes")}
        >
          Сцены
        </button>
        <button
          type="button"
          className={openPanels.sheets ? "chip chip--primary" : "chip"}
          onClick={() => togglePanel("sheets")}
        >
          Персонажи ({actors.length})
        </button>
        <button
          type="button"
          className={openPanels.combat ? "chip chip--primary" : "chip"}
          onClick={() => togglePanel("combat")}
        >
          Бой
        </button>
        <button
          type="button"
          className={openPanels.chat ? "chip chip--primary" : "chip"}
          onClick={() => togglePanel("chat")}
        >
          Чат
        </button>
        <button className="chip" onClick={handleLeave}>
          Выйти
        </button>
      </header>

      {/* Левая плавающая панель инструментов карты */}
      <aside className="map-toolbar">
        <button
          type="button"
          className={tool === "select" ? "chip chip--primary" : "chip"}
          onClick={() => setTool("select")}
          title="Выбор и перемещение (Shift+клик — цель)"
        >
          Курсор
        </button>
        <button
          type="button"
          className={tool === "ruler" ? "chip chip--primary" : "chip"}
          onClick={() => setTool("ruler")}
          title="Линейка дистанции (5 фт/кл.)"
        >
          Линейка
        </button>
        <button
          type="button"
          className={tool === "template" ? "chip chip--primary" : "chip"}
          onClick={() => setTool("template")}
          title="Шаблоны областей (круг, конус, куб, линия)"
        >
          Шаблон
        </button>
        <button
          type="button"
          className={tool === "ping" ? "chip chip--primary" : "chip"}
          onClick={() => setTool("ping")}
          title="Указать точку всем игрокам"
        >
          Пинг
        </button>
        {isGm && (
          <>
            <button
              type="button"
              className={tool === "fog-hide" ? "chip chip--primary" : "chip"}
              onClick={() => setTool("fog-hide")}
              title="Закрыть туманом войны"
            >
              +Туман
            </button>
            <button
              type="button"
              className={tool === "fog-reveal" ? "chip chip--primary" : "chip"}
              onClick={() => setTool("fog-reveal")}
              title="Открыть туман войны"
            >
              −Туман
            </button>
          </>
        )}
        <button
          type="button"
          className="chip"
          onClick={() => setResetSignal((n) => n + 1)}
          title="Отцентрировать карту"
        >
          Центр
        </button>
      </aside>

      {/* Нижняя компактная панель для настроек активного инструмента и цели выбранного токена */}
      {(tool === "template" || isFogTool || selectedTokenCombatant || placedTemplates.length > 0) && (
        <div className="map-bottom-dock">
          {tool === "template" && (
            <div className="tool-popover row">
              {(
                [
                  ["circle", "Круг"],
                  ["cone", "Конус"],
                  ["cube", "Куб"],
                  ["line", "Линия"],
                ] as Array<[TemplateShape, string]>
              ).map(([shape, title]) => (
                <button
                  key={shape}
                  type="button"
                  className={
                    templateConfig.shape === shape ? "chip chip--primary" : "chip"
                  }
                  onClick={() =>
                    setTemplateConfig((prev) => ({ ...prev, shape }))
                  }
                >
                  {title}
                </button>
              ))}
              <label className="row muted" style={{ gap: "4px" }}>
                Фт
                <input
                  type="number"
                  min="5"
                  max="120"
                  step="5"
                  className="num-input"
                  style={{ width: "54px" }}
                  value={templateConfig.sizeFt}
                  onChange={(e) => {
                    const next = Math.min(
                      120,
                      Math.max(5, Math.round((Number(e.target.value) || 20) / 5) * 5)
                    );
                    setTemplateConfig((prev) => ({ ...prev, sizeFt: next }));
                  }}
                />
              </label>
              {TEMPLATE_SIZE_PRESETS.map((sz) => (
                <button
                  key={sz}
                  type="button"
                  className={
                    templateConfig.sizeFt === sz ? "chip chip--primary" : "chip"
                  }
                  onClick={() =>
                    setTemplateConfig((prev) => ({ ...prev, sizeFt: sz }))
                  }
                >
                  {sz}
                </button>
              ))}
              {templateConfig.shape === "line" && (
                <label className="row muted" style={{ gap: "4px" }}>
                  Шир.
                  <input
                    type="number"
                    min="5"
                    max="30"
                    step="5"
                    className="num-input"
                    style={{ width: "48px" }}
                    value={templateConfig.lineWidthFt}
                    onChange={(e) => {
                      const next = Math.min(
                        30,
                        Math.max(5, Math.round((Number(e.target.value) || 5) / 5) * 5)
                      );
                      setTemplateConfig((prev) => ({
                        ...prev,
                        lineWidthFt: next,
                      }));
                    }}
                  />
                </label>
              )}
              {placedTemplates.length > 0 && (
                <>
                  <button
                    type="button"
                    className="chip"
                    onClick={() =>
                      setPlacedTemplates((prev) => prev.slice(0, -1))
                    }
                    title="Убрать последний шаблон"
                  >
                    ↩ Убрать
                  </button>
                  <button
                    type="button"
                    className="chip chip--danger"
                    onClick={() => setPlacedTemplates([])}
                  >
                    Очистить ({placedTemplates.length})
                  </button>
                </>
              )}
            </div>
          )}

          {tool !== "template" && placedTemplates.length > 0 && (
            <div className="tool-popover row">
              <span className="muted">Шаблонов: {placedTemplates.length}</span>
              <button
                type="button"
                className="chip"
                onClick={() => setPlacedTemplates((prev) => prev.slice(0, -1))}
              >
                ↩ Убрать
              </button>
              <button
                type="button"
                className="chip chip--danger"
                onClick={() => setPlacedTemplates([])}
              >
                Очистить
              </button>
            </div>
          )}

          {isFogTool && (
            <div className="tool-popover row">
              <button
                type="button"
                className={fogShape === "brush" ? "chip chip--primary" : "chip"}
                onClick={() => setFogShape("brush")}
              >
                Кисть
              </button>
              <button
                type="button"
                className={fogShape === "rect" ? "chip chip--primary" : "chip"}
                onClick={() => setFogShape("rect")}
              >
                Прямоугольник
              </button>
              {fogShape === "brush" && (
                <>
                  <span className="muted">Размер:</span>
                  {FOG_BRUSH_SIZES.map((sz) => (
                    <button
                      key={sz}
                      type="button"
                      className={
                        fogBrushSize === sz ? "chip chip--primary" : "chip"
                      }
                      onClick={() => setFogBrushSize(sz)}
                    >
                      {sz}×{sz}
                    </button>
                  ))}
                </>
              )}
            </div>
          )}

          {selectedToken && selectedTokenCombatant && (
            <div className="tool-popover row">
              <strong>{selectedToken.name}</strong>
              <button
                type="button"
                className={
                  targetCombatantId === selectedTokenCombatant.id
                    ? "chip chip--danger"
                    : "chip chip--primary"
                }
                onClick={() =>
                  setTargetCombatantId(
                    targetCombatantId === selectedTokenCombatant.id
                      ? null
                      : selectedTokenCombatant.id
                  )
                }
              >
                {targetCombatantId === selectedTokenCombatant.id
                  ? "Снять цель"
                  : "Сделать целью"}
              </button>
            </div>
          )}
        </div>
      )}

      {connError && (
        <div className="conn-banner">
          <p className="error">Ошибка подключения: {connError}</p>
        </div>
      )}

      {/* Слой плавающих окон */}
      <div className="overlay-layer">
        <FloatingPanel
          title="Чат и броски"
          storageKey="chat"
          isOpen={openPanels.chat}
          zIndex={zIndexOf("chat")}
          defaultX={Math.max(120, window.innerWidth - 460)}
          defaultY={68}
          defaultWidth={440}
          defaultHeight={Math.min(560, window.innerHeight - 96)}
          minWidth={360}
          minHeight={320}
          onClose={() => togglePanel("chat")}
          onFocus={() => focusPanel("chat")}
        >
          <div className="form">
            <section className="log log--compact">
              {entries.length === 0 && (
                <p className="muted">Бросков пока нет — сделай первый ниже.</p>
              )}
              {entries.map((entry) => {
                const check = entry.payload.attackCheck;
                const dmgMeta = entry.payload.damageMeta;
                const isDamageRoll = entry.payload.rollKind === "damage";
                const totalDmg = Math.max(0, entry.payload.result.total);
                const halfDmg = Math.floor(totalDmg / 2);
                const doubleDmg = totalDmg * 2;
                const originalTarget = dmgMeta?.targetCombatantId
                  ? combatants.find((c) => c.id === dmgMeta.targetCombatantId) ??
                    null
                  : null;
                const resolvedDmgTarget = originalTarget ?? targetCombatant;
                const usedFallbackTarget =
                  !originalTarget && resolvedDmgTarget !== null;

                return (
                  <article
                    key={entry.id}
                    className={`entry ${entry.isSecret ? "entry--secret" : ""}`}
                  >
                    <div className="entry-head">
                      <strong>{entry.userName ?? "Система"}</strong>
                      <span>{formatTime(entry.createdAt)}</span>
                      {entry.isSecret && (
                        <span className="badge badge--secret">СЕКРЕТ</span>
                      )}
                      {check && (
                        <span className={OUTCOME_META[check.outcome].className}>
                          {OUTCOME_META[check.outcome].text}
                        </span>
                      )}
                    </div>
                    <div className="entry-body">
                      <div>
                        <div>{entry.payload.label}</div>
                        <div className="muted">
                          {entry.payload.result.expression} →{" "}
                          {renderBreakdown(entry.payload.result)}
                        </div>
                        {check && (
                          <div className="muted" style={{ fontSize: "12px" }}>
                            Цель: {check.targetName}
                            {check.targetAc !== null
                              ? ` (AC ${check.targetAc})`
                              : ""}
                            {check.naturalRoll !== null
                              ? ` · d20: ${check.naturalRoll}`
                              : ""}
                          </div>
                        )}
                        {!isGm && isDamageRoll && dmgMeta?.targetName && (
                          <div className="muted" style={{ fontSize: "12px" }}>
                            Цель: {dmgMeta.targetName}
                          </div>
                        )}
                      </div>
                      <div className="total">{entry.payload.result.total}</div>
                    </div>

                    {isGm && isDamageRoll && totalDmg > 0 && (
                      <div className="row damage-actions">
                        {resolvedDmgTarget ? (
                          <>
                            <span className="muted" style={{ fontSize: "12px" }}>
                              → {resolvedDmgTarget.name}
                              {usedFallbackTarget ? " (тек.)" : ""}:
                            </span>
                            <button
                              type="button"
                              className="chip chip--danger"
                              disabled={!connected}
                              onClick={() =>
                                void applyDamageFromLog(
                                  entry.id,
                                  resolvedDmgTarget.id,
                                  resolvedDmgTarget.name,
                                  totalDmg
                                )
                              }
                            >
                              −{totalDmg}
                            </button>
                            <button
                              type="button"
                              className="chip"
                              disabled={!connected || halfDmg === 0}
                              onClick={() =>
                                void applyDamageFromLog(
                                  entry.id,
                                  resolvedDmgTarget.id,
                                  resolvedDmgTarget.name,
                                  halfDmg
                                )
                              }
                              title="Половинный урон (округление вниз по 5e)"
                            >
                              ×½ (−{halfDmg})
                            </button>
                            <button
                              type="button"
                              className="chip chip--danger"
                              disabled={!connected}
                              onClick={() =>
                                void applyDamageFromLog(
                                  entry.id,
                                  resolvedDmgTarget.id,
                                  resolvedDmgTarget.name,
                                  doubleDmg
                                )
                              }
                              title="Удвоенный урон (уязвимость)"
                            >
                              ×2 (−{doubleDmg})
                            </button>
                            {appliedDamage[entry.id] && (
                              <span
                                className="status-ok"
                                style={{ fontSize: "12px" }}
                              >
                                {appliedDamage[entry.id]}
                              </span>
                            )}
                          </>
                        ) : (
                          <span className="muted" style={{ fontSize: "12px" }}>
                            Выбери цель в трекере или на карте, чтобы применить
                            урон.
                          </span>
                        )}
                      </div>
                    )}
                  </article>
                );
              })}
              <div ref={logEndRef} />
            </section>

            <form
              className="form"
              onSubmit={(e) => {
                e.preventDefault();
                void handleRoll();
              }}
            >
              <div className="row">
                {QUICK_ROLLS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    className="chip"
                    onClick={() => setExpression(preset)}
                  >
                    {preset}
                  </button>
                ))}
              </div>
              <div className="form-inputs form-inputs--compact">
                <input
                  type="text"
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                  placeholder="Подпись"
                />
                <input
                  type="text"
                  value={expression}
                  onChange={(e) => setExpression(e.target.value)}
                  placeholder="1d20+5"
                />
                <button type="submit" disabled={!connected || isSending}>
                  Кинуть
                </button>
              </div>
              {isGm && (
                <label className="row muted">
                  <input
                    type="checkbox"
                    checked={isSecret}
                    onChange={(e) => setIsSecret(e.target.checked)}
                  />
                  Скрытый бросок (только GM)
                </label>
              )}
              {rollError && <p className="error">{rollError}</p>}
            </form>
          </div>
        </FloatingPanel>

        <FloatingPanel
          title="Трекер боя"
          storageKey="combat"
          isOpen={openPanels.combat}
          zIndex={zIndexOf("combat")}
          defaultX={112}
          defaultY={68}
          defaultWidth={410}
          maxHeight="calc(100vh - 88px)"
          minHeight={240}
          minWidth={320}
          onClose={() => togglePanel("combat")}
          onFocus={() => focusPanel("combat")}
        >
          <CombatTracker
            socket={socketRef.current}
            connected={connected}
            role={currentUser.role}
            state={combatState}
            tokens={mapState?.tokens ?? []}
            selectedTokenId={selectedTokenId}
            onSelectToken={setSelectedTokenId}
            targetCombatantId={targetCombatantId}
            onSelectTarget={setTargetCombatantId}
          />
        </FloatingPanel>

        <FloatingPanel
          title="Сцены и токены"
          storageKey="scenes"
          isOpen={openPanels.scenes}
          zIndex={zIndexOf("scenes")}
          defaultX={112}
          defaultY={68}
          defaultWidth={390}
          maxHeight="calc(100vh - 88px)"
          minHeight={240}
          minWidth={310}
          onClose={() => togglePanel("scenes")}
          onFocus={() => focusPanel("scenes")}
        >
          <ScenePanel
            currentUserId={currentUser.id}
            socket={socketRef.current}
            connected={connected}
            isGm={isGm}
            mapState={mapState}
            actors={actors}
            selectedTokenId={selectedTokenId}
            onSelectToken={setSelectedTokenId}
            combatState={combatState}
          />
        </FloatingPanel>

        <FloatingPanel
          title="Персонажи"
          storageKey="sheets"
          isOpen={openPanels.sheets}
          zIndex={zIndexOf("sheets")}
          defaultX={120}
          defaultY={72}
          defaultWidth={780}
          defaultHeight={Math.min(700, window.innerHeight - 96)}
          maxHeight="80vh"
          minHeight={300}
          minWidth={460}
          onClose={() => togglePanel("sheets")}
          onFocus={() => focusPanel("sheets")}
        >
          <CharacterSheet
            socket={socketRef.current}
            connected={connected}
            currentUser={currentUser}
            actors={actors}
            targetCombatant={targetCombatant}
            onRoll={sendRollFromSheet}
          />
        </FloatingPanel>
      </div>
    </div>
  );
}