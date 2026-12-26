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
  ClientToServerEvents,
  CombatLogEntry,
  RollAck,
  ServerToClientEvents,
  SessionUser,
} from "../../src/types/events";
import type { MapPingEvent, MapStateView, MapTool } from "../../src/types/map";

type TypedSocket = Socket<ServerToClientEvents, ClientToServerEvents>;
type PanelId = "chat" | "combat" | "sheets" | "scenes";

type DevSetup = {
  campaignId: string;
  gm: { id: string; name: string; role: "gm" };
  player: { id: string; name: string; role: "player" };
};

const STORAGE_KEY = "astratales_dev_setup";
const QUICK_ROLLS = ["1d20", "2d20kh1", "2d20kl1", "2d6+4", "1d8+3"];

function loadSetup(): DevSetup | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as DevSetup) : null;
  } catch {
    return null;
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
        ? term.sign === -1 ? "-" : ""
        : term.sign === -1 ? " - " : " + ";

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

  // Состояние инструментов карты
  const [tool, setTool] = useState<MapTool>("select");
  const [selectedTokenId, setSelectedTokenId] = useState<string | null>(null);
  const [resetSignal, setResetSignal] = useState(0);
  const [incomingPing, setIncomingPing] = useState<{
    seq: number;
    ping: MapPingEvent;
  } | null>(null);

  // Плавающие окна: открыты/закрыты и порядок наложения (z-index)
  const [openPanels, setOpenPanels] = useState<Record<PanelId, boolean>>({
    chat: true,
    combat: false,
    sheets: false,
    scenes: true,
  });
  const [panelOrder, setPanelOrder] = useState<PanelId[]>([
    "sheets",
    "combat",
    "scenes",
    "chat",
  ]);

  // Форма бросков
  const [expression, setExpression] = useState("1d20+5");
  const [label, setLabel] = useState("Атака");
  const [isSecret, setIsSecret] = useState(false);
  const [rollError, setRollError] = useState<string | null>(null);
  const [isSending, setIsSending] = useState(false);

  const socketRef = useRef<TypedSocket | null>(null);
  const logEndRef = useRef<HTMLDivElement | null>(null);
  const pingSeqRef = useRef(0);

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
    setIsSecret(false);
    setRollError(null);
    setConnError(null);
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
    secretOverride?: boolean
  ): Promise<RollAck | null> {
    const socket = socketRef.current;
    if (!socket || !connected) return null;
    try {
      return await socket.timeout(3000).emitWithAck("roll:create", {
        expression: rollExpr,
        label: rollLabel,
        isSecret: currentUser?.role === "gm" && secretOverride === true,
      });
    } catch {
      return { ok: false, error: "Нет ответа от сервера" };
    }
  }

  if (!currentUser) {
    return (
      <main className="page">
        <section className="card form">
          <h1>AstraTales VTT</h1>
          <p className="muted">
            Создай тестовую кампанию и открой эту страницу в двух вкладках — в одной
            войди как Мастер, в другой как Игрок.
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

  return (
    <div className="vtt-root">
      {/* Игровое поле на весь экран позади всех окон */}
      <MapCanvas
        scene={activeScene}
        tokens={mapState?.tokens ?? []}
        isGm={isGm}
        tool={tool}
        selectedTokenId={selectedTokenId}
        resetSignal={resetSignal}
        incomingPing={incomingPing}
        onSelectToken={setSelectedTokenId}
        onMoveToken={(tokenId, x, y) => {
          void socketRef.current?.emitWithAck("token:move", { tokenId, x, y });
        }}
        onFogBatch={(sceneId, mode, cells) => {
          void socketRef.current?.emitWithAck("scene:fog", { sceneId, mode, cells });
        }}
        onPing={(sceneId, xCells, yCells) => {
          void socketRef.current?.emitWithAck("map:ping", { sceneId, xCells, yCells });
        }}
        activeCombatantId={combatState?.activeCombatantId ?? null}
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
          title="Выбор и перемещение"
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
              title="Кисть: закрыть туманом"
            >
              +Туман
            </button>
            <button
              type="button"
              className={tool === "fog-reveal" ? "chip chip--primary" : "chip"}
              onClick={() => setTool("fog-reveal")}
              title="Кисть: открыть туман"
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

      {connError && (
        <div className="conn-banner">
          <p className="error">Ошибка подключения: {connError}</p>
        </div>
      )}

      {/* Слой плавающих окон (пустое место пропускает клики сквозь себя на карту) */}
      <div className="overlay-layer">
        <FloatingPanel
        title="Чат и броски"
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
              {entries.map((entry) => (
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
                  </div>
                  <div className="entry-body">
                    <div>
                      <div>{entry.payload.label}</div>
                      <div className="muted">
                        {entry.payload.result.expression} →{" "}
                        {renderBreakdown(entry.payload.result)}
                      </div>
                    </div>
                    <div className="total">{entry.payload.result.total}</div>
                  </div>
                </article>
              ))}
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
          isOpen={openPanels.combat}
          zIndex={zIndexOf("combat")}
          defaultX={112}
          defaultY={68}
          defaultWidth={410}
          maxHeight="calc(100vh - 88px)"
          minHeight={240}
          onClose={() => togglePanel("combat")}
          onFocus={() => focusPanel("combat")}
          minWidth={320}
        >
          <CombatTracker
            socket={socketRef.current}
            connected={connected}
            role={currentUser.role}
            state={combatState}
            tokens={mapState?.tokens ?? []}
            selectedTokenId={selectedTokenId}
            onSelectToken={setSelectedTokenId}
          />
        </FloatingPanel>

        <FloatingPanel
          title="Сцены и токены"
          isOpen={openPanels.scenes}
          zIndex={zIndexOf("scenes")}
          defaultX={112}
          defaultY={68}
          defaultWidth={390}
          maxHeight="calc(100vh - 88px)"
          minHeight={240}
          onClose={() => togglePanel("scenes")}
          onFocus={() => focusPanel("scenes")}
          minWidth={310}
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
          isOpen={openPanels.sheets}
          zIndex={zIndexOf("sheets")}
          defaultX={120}
          defaultY={72}
          defaultWidth={780}
          maxHeight="80vh"
          minHeight={300}
          minWidth={460}
          onClose={() => togglePanel("sheets")}
          onFocus={() => focusPanel("sheets")}
          defaultHeight={Math.min(700, window.innerHeight - 96)}
        >
          <CharacterSheet
            socket={socketRef.current}
            connected={connected}
            currentUser={currentUser}
            actors={actors}
            onRoll={sendRollFromSheet}
          />
        </FloatingPanel>
      </div>
    </div>
  );
}