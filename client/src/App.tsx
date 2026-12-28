import { TokenActions, type MenuPoint } from "./TokenActions";
import { useAreaAim, type StartAim } from "./AreaAim";
import { SpellResult } from "./SpellBook";
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { io, type Socket } from "socket.io-client";
import { MessageForm, useJournal } from "./Journal";
import { Party } from "./Lobby";
import { CharacterSheet } from "./CharacterSheet";
import { CombatTracker } from "./CombatTracker";
import { FloatingPanel } from "./FloatingPanel";
import { ScenePanel } from "./ScenePanel";
import type { CombatStateView } from "../../src/types/combat";
import type { RollResult } from "../../src/types/dice";
import type { ActorView } from "../../src/types/dnd";
import type {
  AttackOutcome,
  Campaign,
  ClientToServerEvents,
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
  TemplateChangeInput,
  TemplateConfig,
  TemplateShape,
} from "../../src/types/map";

const MapCanvas = lazy(async () => ({ default: (await import("./MapCanvas")).MapCanvas }));

type TypedSocket = Socket<ServerToClientEvents, ClientToServerEvents>;
type PanelId = "chat" | "combat" | "sheets" | "scenes";

type SavedLayout = {
  openPanels: Record<PanelId, boolean>;
  panelOrder: PanelId[];
};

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

function loadLayout(): SavedLayout {
  const fallback: SavedLayout = {
    openPanels: window.innerWidth < 960
      ? { chat: false, combat: false, sheets: false, scenes: false }
      : { ...DEFAULT_OPEN_PANELS },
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

export function App({ currentUser, handleLeave }: {
  currentUser: Campaign;
  handleLeave: () => void;
}) {
  const [members, setMembers] = useState<SessionUser[]>([]);
  const [partyOpen, setPartyOpen] = useState(false);

  const [connected, setConnected] = useState(false);
  const [connError, setConnError] = useState<string | null>(null);
  const [writing, setWriting] = useState(false);
  const [combatState, setCombatState] = useState<CombatStateView | null>(null);
  const [actors, setActors] = useState<ActorView[]>([]);
  const [mapState, setMapState] = useState<MapStateView | null>(null);

  // Состояние инструментов карты и выбора цели
  const [tool, setTool] = useState<MapTool>("select");
  const [menu, setMenu] = useState<MenuPoint | null>(null);
  const [sheetRequest, setSheetRequest] = useState<{ actorId: string; book: boolean }>();
  const [selectedTokenId, setSelectedTokenId] = useState<string | null>(null);
  const [targetCombatantId, setTargetCombatantId] = useState<string | null>(null);
  const [fogShape, setFogShape] = useState<FogShape>("brush");
  const [fogBrushSize, setFogBrushSize] = useState<number>(1);
  const [templateConfig, setTemplateConfig] = useState<TemplateConfig>({
    shape: "circle",
    sizeFt: 20,
    lineWidthFt: 5,
  });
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
  const [autoHp, setAutoHp] = useState(false);
  const [changingAuto, setChangingAuto] = useState(false);
  const [appliedDamage, setAppliedDamage] = useState<Record<string, string>>({});

  const socketRef = useRef<TypedSocket | null>(null);
  const journal = useJournal(socketRef, connected, openPanels.chat);
  const { onDisconnect, onHistory, onEntry } = journal;
  const header = useRef<HTMLElement>(null);

  useLayoutEffect(() => {
    const bar = header.current;
    if (!bar) return;
    function fitPanels() {
      if (bar) bar.parentElement?.style.setProperty("--panel-top", Math.ceil(bar.getBoundingClientRect().bottom + 8) + "px");
    }
    const observer = new ResizeObserver(fitPanels);
    observer.observe(bar);
    fitPanels();
    return () => observer.disconnect();
  }, []);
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
    const socket: TypedSocket = io({ auth: { campaignId: currentUser.campaignId } });
    socketRef.current = socket;

    socket.on("connect", () => {
      setConnected(true);
      setConnError(null);
    });
    socket.on("campaign:members", setMembers);
    socket.on("disconnect", reason => {
      setAutoHp(false);
      onDisconnect();
      setConnected(false);
      if (reason === "io server disconnect") handleLeave();
    });
    socket.on("connect_error", (err) => {
      setConnected(false);
      if (!socket.active) handleLeave();
      else setConnError(err.message);
    });

    socket.on("log:history", onHistory);
    socket.on("log:new", onEntry);
    socket.on("combat:auto", setAutoHp);
    socket.on("combat:state", (state) => setCombatState(state));
    socket.on("actors:state", (list) => setActors(list));
    socket.on("map:state", (state) => setMapState(state));
    socket.on("map:ping", (ping) => {
      pingSeqRef.current += 1;
      setIncomingPing({ seq: pingSeqRef.current, ping });
    });

    return () => {
      socket.removeAllListeners();
      socket.close();
      socketRef.current = null;
      setConnected(false);
    };
  }, [currentUser, handleLeave, onDisconnect, onHistory, onEntry]);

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

  async function changeTemplates(input: TemplateChangeInput) {
    const socket = socketRef.current;
    if (!socket?.connected) return;
    try {
      const ack = await socket.timeout(4000).emitWithAck("scene:templates", input);
      setConnError(ack.ok ? null : ack.error);
    } catch {
      setConnError("Не удалось обновить шаблоны");
    }
  }

  function focusPanel(id: PanelId) {
    setPanelOrder((prev) => [...prev.filter((p) => p !== id), id]);
  }

  function togglePanel(id: PanelId) {
    if (aim.active) { aim.cancel(); return; }
    if (!openPanels[id]) focusPanel(id);
    setOpenPanels(prev => ({ ...prev, [id]: !prev[id] }));
  }

  function zIndexOf(id: PanelId): number {
    return 30 + panelOrder.indexOf(id);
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
        isSecret: currentUser.role === "gm" && isSecret,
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
        isSecret: currentUser.role === "gm" && secretOverride === true,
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

  async function toggleAuto(enabled: boolean) {
    const socket = socketRef.current;
    if (!socket?.connected || changingAuto) return;
    setChangingAuto(true);
    try {
      const ack = await socket.timeout(4000).emitWithAck("combat:auto", enabled);
      if (!ack.ok) setConnError(ack.error);
    } catch {
      setConnError("Не удалось подтвердить режим «Авто». Проверь соединение.");
    } finally { setChangingAuto(false); }
  }

  async function applyRoll(
    entryId: string,
    combatantId: string,
    combatantName: string,
    amount: number,
    kind: "damage" | "heal" = "damage"
  ) {
    const socket = socketRef.current;
    if (!socket || !connected) return;
    if (!amount) {
      setAppliedDamage(prev => ({ ...prev, [entryId]: `Без урона → ${combatantName}` }));
      return;
    }
    setRollError(null);
    try {
      const ack = await socket.timeout(4000).emitWithAck("combat:hp", {
        combatantId,
        action: { kind, amount },
      });
      if (!ack.ok) {
        setRollError(ack.error);
        return;
      }
      setAppliedDamage((prev) => ({
        ...prev,
        [entryId]: `${kind === "heal" ? "+" : "−"}${amount} → ${combatantName}`,
      }));
    } catch {
      setRollError("Нет ответа от сервера");
    }
  }

  const isGm = currentUser.role === "gm";
  const activeScene =
    mapState?.scenes.find((s) => s.id === mapState.activeSceneId) ?? null;
  const placedTemplates = activeScene?.templates ?? [];
  const aim = useAreaAim({
    scene: activeScene, actors, tokens: mapState?.tokens ?? [], config: templateConfig,
    socket: socketRef.current,
    done(success) {
      setTool("select");
      if (success) {
        setOpenPanels(prev => ({ ...prev, sheets: false, chat: true }));
        focusPanel("chat");
      }
    },
  });
  const removable = placedTemplates.filter(t => isGm || t.ownerId === currentUser.id);
  const templateActions = activeScene && removable.length > 0 && (
    <>
      <button type="button" className="chip" disabled={!connected}
        onClick={() => void changeTemplates({
          action: "remove", sceneId: activeScene.id, ids: [removable[removable.length - 1].id],
        })}>
        {isGm ? "↩ Убрать последний" : "↩ Убрать свой"}
      </button>
      {removable.length > 1 && <button type="button" className="chip chip--danger" disabled={!connected}
        onClick={() => void changeTemplates({
          action: "remove", sceneId: activeScene.id, ids: removable.map(t => t.id),
        })}>
        {isGm ? "Очистить все" : "Очистить свои"} ({removable.length})
      </button>}
    </>
  );
  const combatants = combatState?.combatants ?? [];
  const targetCombatant =
    combatants.find((c) => c.id === targetCombatantId) ?? null;
  const selectedToken =
    mapState?.tokens.find((t) => t.id === selectedTokenId) ?? null;
  const menuToken = mapState?.tokens.find(t => t.id === menu?.tokenId);
  useEffect(() => { setMenu(null); }, [activeScene?.id, tool]);
  const startAim: StartAim | undefined = activeScene ? (input, spell) => {
    setTool("template");
    setConnError(null);
    aim.begin(input, spell);
  } : undefined;
  function openActor(actorId: string, book: boolean) {
    setSheetRequest({ actorId, book });
    setOpenPanels(prev => ({ ...prev, sheets: true }));
    focusPanel("sheets");
    setMenu(null);
  }
  function selectOnMap(id: string | null) {
    const hit = mapState?.tokens.find(t => t.id === id);
    const owned = (actorId?: string | null) => actors.some(a => a.id === actorId && a.ownerId === currentUser.id);
    if (!isGm && hit?.combatantId && !owned(hit.actorId)) {
      setTargetCombatantId(hit.combatantId);
      if (owned(selectedToken?.actorId)) return;
    }
    setSelectedTokenId(id);
  }
  const isFogTool = isGm && (tool === "fog-hide" || tool === "fog-reveal");

  return (
    <div className="vtt-root">
      {/* Игровое поле на весь экран позади всех окон */}
      <Suspense fallback={<div className="map-empty">Загрузка карты…</div>}>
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
          templateConfig={aim.settings}
          areaTargets={aim.targetIds}
          placedTemplates={aim.preview ? [...placedTemplates, aim.preview] : placedTemplates}
          resetSignal={resetSignal}
          incomingPing={incomingPing}
          onSelectToken={selectOnMap}
          onTokenMenu={(tokenId, x, y) => setMenu({ tokenId, x, y })}
          onSelectTarget={setTargetCombatantId}
          onMoveToken={(tokenId, x, y) => {
            void socketRef.current?.timeout(4000).emitWithAck("token:move", { tokenId, x, y })
              .then(ack => {
                if (!ack.ok) throw new Error(ack.error);
                setConnError(null);
              })
              .catch(err => {
                setConnError(err.message);
                setMapState(prev => prev && { ...prev, tokens: [...prev.tokens] });
              });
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
          onAddTemplate={(sceneId, template) => {
            if (aim.active) aim.place(template);
            else void changeTemplates({ action: "add", sceneId, template });
          }}
        />
      </Suspense>

      {/* Плавающая верхняя панель */}
      <header ref={header} className="top-bar">
        <strong title={currentUser.campaignName} style={{ maxWidth: "16vw", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {currentUser.campaignName}
        </strong>
        <span className={`badge ${isGm ? "badge--gm" : ""}`}>
          {currentUser.name} ({currentUser.role.toUpperCase()})
        </span>
        <span className={`badge ${connected ? "badge--online" : "badge--offline"}`}>
          {connected ? "online" : "offline"}
        </span>
        {combatState && !combatState.isActive && (
          <span className="badge badge--secret" title="На паузе токены перемещает только мастер. Снять паузу можно в трекере боя">Пауза</span>
        )}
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
        {isGm && <label className="auto-hp"
          title="Применять урон и лечение мастера и игроков к целям в бою. Сопротивления и уязвимости не учитываются. Отмена в трекере боя.">
          <input type="checkbox" checked={autoHp} disabled={!connected || changingAuto}
            onChange={e => void toggleAuto(e.target.checked)} />
          Авто
        </label>}
        <button
          type="button"
          className={openPanels.chat ? "chip chip--primary" : "chip"}
          onClick={() => togglePanel("chat")}
        >
          Чат
        </button>
        <button className="chip" onClick={() => setPartyOpen(true)}>Участники ({members.length})</button>
        <button className="chip" onClick={handleLeave}>
          Кампании
        </button>
      </header>
      {partyOpen && (
        <Party campaign={currentUser} members={members} actors={actors}
          onClose={() => setPartyOpen(false)}
          assign={async (actorId, ownerId) => {
            if (!socketRef.current?.connected) throw new Error("Нет подключения");
            const ack = await socketRef.current.timeout(4000).emitWithAck("actor:assign", { actorId, ownerId });
            if (!ack.ok) throw new Error(ack.error);
          }}
        />
      )}

      {/* Левая плавающая панель инструментов карты */}
      <aside className="map-toolbar" hidden={aim.active}>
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
      {(tool === "template" || isFogTool || (!selectedToken && removable.length > 0)) && (
        <div className="map-bottom-dock">
          {aim.controls}
          {tool === "template" && !aim.fixed && (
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
                  aria-pressed={templateConfig.shape === shape}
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
                  aria-pressed={templateConfig.sizeFt === sz}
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
              {!aim.active && templateActions}
            </div>
          )}

          {tool !== "template" && !selectedToken && removable.length > 0 && (
            <div className="tool-popover row">{templateActions}</div>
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


        </div>
      )}

      {tool === "select" && !aim.active && (
        <TokenActions selected={selectedToken} menu={menu} menuToken={menuToken}
          setMenu={setMenu} selectToken={setSelectedTokenId} openActor={openActor}
          actors={actors} currentUser={currentUser} socket={socketRef.current} connected={connected}
          combat={combatState} combatants={combatants} targetCombatant={targetCombatant}
          selectTarget={setTargetCombatantId} onArea={startAim} onRoll={sendRollFromSheet} />
      )}

      {connError && (
        <div className="conn-banner">
          <button className="chip" onClick={() => setConnError(null)}>{connError} ×</button>
        </div>
      )}

      {/* Слой плавающих окон */}
      <div className="overlay-layer" hidden={aim.active}>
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
          <div className="chat-panel">
            {journal.controls}
            <section className="log log--compact" ref={journal.log} onScroll={journal.onScroll}>
              {journal.beforeEntries}
              {journal.entries.map((entry) => {
                const check = entry.payload.attackCheck;
                const dmgMeta = entry.payload.damageMeta;
                const isDamageRoll = entry.payload.rollKind === "damage";
                const spell = entry.payload.spell;
                const totalDmg = spell?.amount ?? Math.max(0, entry.payload.result?.total ?? 0);
                const halfDmg = Math.floor(totalDmg / 2);
                const doubleDmg = totalDmg * 2;
                const originalTarget = dmgMeta?.targetCombatantId
                  ? combatants.find((c) => c.id === dmgMeta.targetCombatantId) ??
                    null
                  : null;
                const resolvedDmgTarget = spell && (spell.areaTokenId || dmgMeta?.targetCombatantId)
                  ? originalTarget : originalTarget ?? targetCombatant;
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
                      {entry.eventType === "whisper" ? (
                        <span className="badge badge--gm">Шёпот → {entry.payload.recipientName}</span>
                      ) : entry.isSecret && (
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
                        <div className="journal-label">{entry.payload.label}</div>
                        {entry.payload.result && (
                          <div className="muted">
                            {entry.payload.result.expression} → {renderBreakdown(entry.payload.result)}
                          </div>
                        )}
                        {spell && <SpellResult entry={entry} />}
                        {isGm && spell?.areaTokenId && totalDmg > 0 && !originalTarget && <span className="muted">Цель вне трекера · измени HP вручную</span>}
                        {entry.payload.concentrationDc && (
                          <strong className="status-ok">
                            Концентрация · спасбросок Телосложения DC {entry.payload.concentrationDc}
                          </strong>
                        )}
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
                      {entry.payload.result && <div className="total">{spell?.amount ?? entry.payload.result.total}</div>}
                    </div>

                    {entry.payload.autoApplied && <div className="status-ok">
                      Авто · {spell?.heal ? "Лечение" : "Урон"} {totalDmg} → {dmgMeta?.targetName}
                    </div>}
                    {isGm && !entry.payload.autoApplied && (isDamageRoll || (entry.eventType === "roll" && !check && resolvedDmgTarget)) && totalDmg > 0 && (
                      <div className="row damage-actions">
                        {resolvedDmgTarget ? (
                          <>
                            <span className="muted" style={{ fontSize: "12px" }}>
                              → {resolvedDmgTarget.name}
                              {usedFallbackTarget ? " (тек.)" : ""}:
                            </span>
                            {([
                              ["Урон", totalDmg],
                              ["Половина", halfDmg],
                              ["Сопротивление", halfDmg],
                              ["Уязвимость", doubleDmg],
                              ["Иммунитет", 0],
                              ["Лечение", totalDmg],
                            ] as const).filter(([text]) => !spell || (spell.heal ? text === "Лечение" :
                              text !== "Лечение" && text !== "Половина")).map(([text, value]) => (
                              <button key={text} type="button"
                                className={text === "Лечение" ? "chip chip--heal" : "chip"}
                                disabled={!connected || value > 9999}
                                onClick={() => void applyRoll(
                                  entry.id, resolvedDmgTarget.id, resolvedDmgTarget.name, value,
                                  text === "Лечение" ? "heal" : "damage"
                                )}>
                                {text} {value}
                              </button>
                            ))}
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
            </section>
            <div className="row">
              <button className="chip" aria-pressed={!writing} onClick={() => setWriting(false)}>Кубы</button>
              <button className="chip" aria-pressed={writing} onClick={() => setWriting(true)}>Сообщение</button>
            </div>
            <div hidden={!writing}>
              <MessageForm socket={socketRef.current} members={members} userId={currentUser.id} />
            </div>
            {!writing && <form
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
            </form>}
            {rollError && <p className="error">{rollError}</p>}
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
            ownedActorIds={actors.filter(a => a.ownerId === currentUser.id).map(a => a.id)}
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
            combatants={combatants}
            selectTarget={setTargetCombatantId}
            request={sheetRequest}
            onArea={startAim}
            onRoll={sendRollFromSheet}
          />
        </FloatingPanel>
      </div>
    </div>
  );
}
