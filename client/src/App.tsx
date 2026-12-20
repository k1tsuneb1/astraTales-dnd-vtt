import { useEffect, useRef, useState } from "react";
import { io, type Socket } from "socket.io-client";
// Переиспользуем те же самые контракты, что и сервер (при сборке import type полностью вырезается)
import type {
  ClientToServerEvents,
  CombatLogEntry,
  ServerToClientEvents,
  SessionUser,
} from "../../src/types/events";
import type { RollResult } from "../../src/types/dice";
import { CombatTracker } from "./CombatTracker";
import type { CombatStateView } from "../../src/types/combat";

// На клиенте порядок дженериков: сначала входящие (от сервера), затем исходящие (к серверу)
type TypedSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

type DevSetup = {
  campaignId: string;
  gm: { id: string; name: string; role: "gm" };
  player: { id: string; name: string; role: "player" };
};

const STORAGE_KEY = "astratales_dev_setup";
const QUICK_ROLLS = ["1d20", "2d20kh1", "2d20kl1", "2d6+4", "1d8+3"];

// Читаем сохранённую dev-кампанию, чтобы во второй вкладке браузера сразу войти другим пользователем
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

// Рисуем разбивку каждого слагаемого: отброшенные кубы (kh/kl) перечёркиваем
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
  // Ленивая инициализация () => loadSetup() выполняется только один раз при старте
  const [setup, setSetup] = useState<DevSetup | null>(() => loadSetup());
  const [currentUser, setCurrentUser] = useState<SessionUser | null>(null);

  const [connected, setConnected] = useState(false);
  const [connError, setConnError] = useState<string | null>(null);
  const [entries, setEntries] = useState<CombatLogEntry[]>([]);
  const [combatState, setCombatState] = useState<CombatStateView | null>(null);

  // Поля формы броска
  const [expression, setExpression] = useState("1d20+5");
  const [label, setLabel] = useState("Атака");
  const [isSecret, setIsSecret] = useState(false);
  const [rollError, setRollError] = useState<string | null>(null);
  const [isSending, setIsSending] = useState(false);

  // useRef хранит изменяемую ссылку без лишних перерисовок React
  const socketRef = useRef<TypedSocket | null>(null);
  const logEndRef = useRef<HTMLDivElement | null>(null);

  // Эффект управляет жизненным циклом WebSocket: открывается при выборе пользователя
  // и гарантированно закрывается при выходе или размонтировании (важно для StrictMode)
  useEffect(() => {
    if (!currentUser) return;

    // Без URL клиент стучится на текущий origin (localhost:5173), а Vite проксирует на :3000
    const socket: TypedSocket = io({ auth: { userId: currentUser.id } });
    socketRef.current = socket;

    socket.on("connect", () => {
      setConnected(true);
      setConnError(null);
    });

    socket.on("disconnect", () => {
      setConnected(false);
    });

    socket.on("connect_error", (err) => {
      setConnected(false);
      setConnError(err.message);
    });

    socket.on("log:history", (history) => {
      setEntries(history);
    });

    // Важно создавать новый массив [...prev, entry], а не делать prev.push() — иначе React не увидит обновление
    socket.on("log:new", (entry) => {
      setEntries((prev) => [...prev, entry]);
    });

    socket.on("combat:state", (state) => {
      setCombatState(state);
    });

    return () => {
      socket.close();
      socketRef.current = null;
      setConnected(false);
    };
  }, [currentUser]);

  // Автопрокрутка ленты вниз при появлении новой записи
  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [entries]);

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

  function handleEnter(user: DevSetup["gm"] | DevSetup["player"], campaignId: string) {
    setEntries([]);
    setRollError(null);
    setConnError(null);
    setIsSecret(false);
    setCurrentUser({ id: user.id, campaignId, name: user.name, role: user.role });
    setCombatState(null);  
  }

  function handleLeave() {
    setCurrentUser(null);
    setEntries([]);
    setIsSecret(false);
    setRollError(null);
    setConnError(null);
    setCombatState(null);
  }

  async function handleRoll() {
    const socket = socketRef.current;
    if (!socket || !connected || isSending) return;

    setRollError(null);
    setIsSending(true);
    try {
      const ack = await socket.emitWithAck("roll:create", {
        expression,
        label,
        isSecret: currentUser?.role === "gm" && isSecret,
      });
      if (!ack.ok) {
        setRollError(ack.error);
      }
    } catch {
      setRollError("Нет ответа от сервера");
    } finally {
      setIsSending(false);
    }
  }

  // Экран входа (пока не выбрана роль)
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

  // Основной экран стола
  return (
    <main className="page">
      <header className="card row">
        <strong>AstraTales VTT</strong>
        <span className={`badge ${currentUser.role === "gm" ? "badge--gm" : ""}`}>
          {currentUser.name} ({currentUser.role.toUpperCase()})
        </span>
        <span className={`badge ${connected ? "badge--online" : "badge--offline"}`}>
          {connected ? "online" : "offline"}
        </span>
        <span className="spacer" />
        <button className="secondary" onClick={handleLeave}>
          Сменить роль
        </button>
      </header>

      {connError && (
        <div className="card">
          <p className="error">Ошибка подключения: {connError}</p>
        </div>
      )}
      <div className="workspace">
        <div className="log-column">
            <section className="card log">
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

        <form className="card form" onSubmit={(e) => {
            // Не даём браузеру перезагрузить страницу при отправке формы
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

            <div className="form-inputs">
            <input
                type="text"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="Подпись (например, Атака мечом)"
            />
            <input
                type="text"
                value={expression}
                onChange={(e) => setExpression(e.target.value)}
                placeholder="1d20+5"
            />
            <button type="submit" disabled={!connected || isSending}>
                Бросить
            </button>
            </div>

            {currentUser.role === "gm" && (
            <label className="row muted">
                <input
                type="checkbox"
                checked={isSecret}
                onChange={(e) => setIsSecret(e.target.checked)}
                />
                Скрытый бросок (видит только мастер)
            </label>
            )}

            {rollError && <p className="error">{rollError}</p>}
        </form>
      </div>
      <CombatTracker
          socket={socketRef.current}
          connected={connected}
          role={currentUser.role}
          state={combatState}
        />
      </div>
    </main>
  );
}