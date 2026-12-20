import { useState } from "react";
import type { Socket } from "socket.io-client";
import type {
  CombatantView,
  CombatStateView,
  HealthStatus,
  HpAction,
} from "../../src/types/combat";
import type { ActorKind, UserRole } from "../../src/types/dnd";
import type {
  ClientToServerEvents,
  ServerToClientEvents,
} from "../../src/types/events";

type TypedSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

type Props = {
  socket: TypedSocket | null;
  connected: boolean;
  role: UserRole;
  state: CombatStateView | null;
};

const KIND_LABELS: Record<ActorKind, string> = {
  pc: "PC",
  npc: "NPC",
  monster: "MON",
};

const STATUS_LABELS: Record<HealthStatus, string> = {
  healthy: "Здоров",
  injured: "Ранен",
  bloodied: "Окровавлен",
  down: "Повержен",
};

const CONDITION_PRESETS = [
  "Концентрация",
  "Отравлен",
  "Сбит с ног",
  "Оглушён",
  "Испуган",
  "Невидим",
];

function CombatantCard({
  item,
  isActive,
  isGm,
  disabled,
  onHp,
  onToggleCondition,
  onToggleHidden,
  onRemove,
}: {
  item: CombatantView;
  isActive: boolean;
  isGm: boolean;
  disabled: boolean;
  onHp: (action: HpAction) => void;
  onToggleCondition: (condition: string) => void;
  onToggleHidden: () => void;
  onRemove: () => void;
}) {
  // Значение урона/хила хранится локально в карточке каждого существа
  const [amount, setAmount] = useState("5");
  const parsedAmount = Math.max(0, Math.floor(Number(amount) || 0));

  // У монстров для игрока hpCurrent и hpMax приходят null с сервера
  const hasNumbers = item.hpCurrent !== null && item.hpMax !== null;
  const hpPercent = hasNumbers
    ? Math.max(0, Math.min(100, (item.hpCurrent! / item.hpMax!) * 100))
    : null;

  return (
    <article
      className={[
        "combatant",
        isActive ? "combatant--active" : "",
        item.isHidden ? "combatant--hidden" : "",
      ]
        .filter(Boolean)
        .join(" ")}
    >
      <div className="row">
        <span className="init-badge">{item.initiative}</span>
        <strong>{item.name}</strong>
        <span className={`badge badge--kind-${item.kind}`}>
          {KIND_LABELS[item.kind]}
        </span>
        {item.ac !== null && <span className="muted">AC {item.ac}</span>}
        {item.isHidden && <span className="badge badge--secret">СКРЫТ</span>}
        <span className="spacer" />
        {isGm && (
          <>
            <button
              type="button"
              className="chip"
              disabled={disabled}
              onClick={onToggleHidden}
              title={item.isHidden ? "Показать игрокам" : "Скрыть от игроков"}
            >
              {item.isHidden ? "Показать" : "Скрыть"}
            </button>
            <button
              type="button"
              className="chip chip--danger"
              disabled={disabled}
              onClick={onRemove}
              title="Убрать из боя"
            >
              ×
            </button>
          </>
        )}
      </div>

      {/* Полоса здоровья: числа для GM и PC, либо текстовый статус для игроков на монстрах */}
      <div className="hp-row">
        <div className="hp-bar">
          {hpPercent !== null ? (
            <div
              className={`hp-fill hp-fill--${item.healthStatus}`}
              style={{ width: `${hpPercent}%` }}
            />
          ) : (
            <div className={`hp-fill hp-fill--${item.healthStatus} hp-fill--full`} />
          )}
        </div>
        <span className="hp-text">
          {hasNumbers ? (
            <>
              {item.hpCurrent}/{item.hpMax}
              {item.hpTemp !== null && item.hpTemp > 0 && (
                <span className="hp-temp"> (+{item.hpTemp})</span>
              )}
            </>
          ) : (
            STATUS_LABELS[item.healthStatus]
          )}
        </span>
      </div>

      {/* Теги активных состояний (для GM клик снимает тег) */}
      {(item.conditions.length > 0 || isGm) && (
        <div className="row">
          {item.conditions.map((cond) => (
            <button
              key={cond}
              type="button"
              className="cond-tag"
              disabled={!isGm || disabled}
              onClick={() => isGm && onToggleCondition(cond)}
            >
              {cond}
              {isGm ? " ×" : ""}
            </button>
          ))}
          {isGm && (
            <select
              className="cond-select"
              value=""
              disabled={disabled}
              onChange={(e) => {
                if (e.target.value) onToggleCondition(e.target.value);
              }}
            >
              <option value="">+ статус</option>
              {CONDITION_PRESETS.map((preset) => (
                <option key={preset} value={preset}>
                  {item.conditions.includes(preset) ? `Снять: ${preset}` : preset}
                </option>
              ))}
            </select>
          )}
        </div>
      )}

      {/* Быстрые кнопки урона / лечения / временных хитов — только мастеру */}
      {isGm && (
        <div className="row">
          <input
            type="number"
            min="0"
            max="9999"
            className="num-input"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
          />
          <button
            type="button"
            className="chip chip--danger"
            disabled={disabled || parsedAmount === 0}
            onClick={() => onHp({ kind: "damage", amount: parsedAmount })}
          >
            -Урон
          </button>
          <button
            type="button"
            className="chip chip--heal"
            disabled={disabled || parsedAmount === 0}
            onClick={() => onHp({ kind: "heal", amount: parsedAmount })}
          >
            +Хил
          </button>
          <button
            type="button"
            className="chip chip--temp"
            disabled={disabled || parsedAmount === 0}
            onClick={() => onHp({ kind: "temp", amount: parsedAmount })}
          >
            +Врем.
          </button>
        </div>
      )}
    </article>
  );
}

export function CombatTracker({ socket, connected, role, state }: Props) {
  const isGm = role === "gm";
  const [error, setError] = useState<string | null>(null);

  // Поля формы добавления участника
  const [name, setName] = useState("");
  const [kind, setKind] = useState<ActorKind>("monster");
  const [initiative, setInitiative] = useState("10");
  const [hpMax, setHpMax] = useState("15");
  const [ac, setAc] = useState("13");
  const [isHidden, setIsHidden] = useState(false);

  const disabled = !socket || !connected;

  // Хелпер для показа ошибок от сервера на любом действии трекера
  function handleAck(ack: { ok: true } | { ok: false; error: string }) {
    setError(ack.ok ? null : ack.error);
  }

  async function handleAdd() {
    if (!socket || disabled) return;
    setError(null);

    try {
      // timeout(3000) заставит промис упасть в catch, если сервер не ответит за 3 секунды
      // (например, не перезапущен или в нём не подключён registerCombatHandlers)
      const ack = await socket.timeout(3000).emitWithAck("combat:add", {
        name,
        kind,
        initiative: Number(initiative),
        hpMax: Number(hpMax),
        ac: ac.trim() === "" ? null : Number(ac),
        isHidden,
      });
      handleAck(ack);
      if (ack.ok) {
        setName("");
      }
    } catch (err) {
      // Ловим таймаут или сетевой сбой — вместо молчания покажем текст прямо в трекере
      setError(
        err instanceof Error
          ? `Нет ответа от сервера: ${err.message}`
          : "Нет ответа от сервера"
      );
    }
  }

  const combatants = state?.combatants ?? [];

  return (
    <aside className="card tracker">
      <div className="row">
        <strong>Трекер боя</strong>
        <span className="badge">Раунд {state?.round ?? 1}</span>
        <span
          className={`badge ${state?.isActive ? "badge--online" : ""}`}
        >
          {state?.isActive ? "Идёт" : "Пауза"}
        </span>
      </div>

      {isGm && (
        <div className="row">
          <button
            type="button"
            className="chip"
            disabled={disabled || combatants.length === 0}
            onClick={() =>
              void socket
                ?.emitWithAck("combat:toggleActive", {
                  active: !(state?.isActive ?? false),
                })
                .then(handleAck)
            }
          >
            {state?.isActive ? "Пауза" : "Начать"}
          </button>
          <button
            type="button"
            className="chip"
            disabled={disabled || combatants.length === 0}
            onClick={() =>
              void socket
                ?.emitWithAck("combat:turn", { direction: "prev" })
                .then(handleAck)
            }
          >
            ← Ход
          </button>
          <button
            type="button"
            disabled={disabled || combatants.length === 0}
            className="chip chip--primary"
            onClick={() =>
              void socket
                ?.emitWithAck("combat:turn", { direction: "next" })
                .then(handleAck)
            }
          >
            Ход →
          </button>
          <span className="spacer" />
          <button
            type="button"
            className="chip chip--danger"
            disabled={disabled || combatants.length === 0}
            onClick={() =>
              void socket?.emitWithAck("combat:clear").then(handleAck)
            }
          >
            Очистить
          </button>
        </div>
      )}

      {error && <p className="error">{error}</p>}

      <div className="combatants-list">
        {combatants.length === 0 && (
          <p className="muted">
            {isGm
              ? "Добавь участников боя ниже."
              : "Мастер ещё не начал бой."}
          </p>
        )}
        {combatants.map((item) => (
          <CombatantCard
            key={item.id}
            item={item}
            isActive={state?.activeCombatantId === item.id}
            isGm={isGm}
            disabled={disabled}
            onHp={(action) =>
              void socket
                ?.emitWithAck("combat:hp", { combatantId: item.id, action })
                .then(handleAck)
            }
            onToggleCondition={(condition) =>
              void socket
                ?.emitWithAck("combat:toggleCondition", {
                  combatantId: item.id,
                  condition,
                })
                .then(handleAck)
            }
            onToggleHidden={() =>
              void socket
                ?.emitWithAck("combat:toggleHidden", { combatantId: item.id })
                .then(handleAck)
            }
            onRemove={() =>
              void socket
                ?.emitWithAck("combat:remove", { combatantId: item.id })
                .then(handleAck)
            }
          />
        ))}
      </div>

      {isGm && (
        <form
          className="add-form"
          onSubmit={(e) => {
            e.preventDefault();
            void handleAdd();
          }}
        >
          <div className="row">
            <input
              type="text"
              placeholder="Имя (Гоблин, Торин...)"
              value={name}
              onChange={(e) => setName(e.target.value)}
              style={{ flex: 1, minWidth: "120px" }}
            />
            <select
              className="select-input"
              value={kind}
              onChange={(e) => setKind(e.target.value as ActorKind)}
            >
              <option value="pc">PC</option>
              <option value="monster">MON</option>
              <option value="npc">NPC</option>
            </select>
          </div>

          <div className="row">
            <label className="mini-field">
              <span>Иниц.</span>
              <div className="row" style={{ gap: "4px", flexWrap: "nowrap" }}>
                <input
                  type="number"
                  className="num-input"
                  value={initiative}
                  onChange={(e) => setInitiative(e.target.value)}
                />
                <button
                  type="button"
                  className="chip"
                  title="Случайный d20"
                  onClick={() =>
                    setInitiative(String(Math.floor(Math.random() * 20) + 1))
                  }
                >
                  d20
                </button>
              </div>
            </label>
            <label className="mini-field">
              <span>HP</span>
              <input
                type="number"
                min="1"
                className="num-input"
                value={hpMax}
                onChange={(e) => setHpMax(e.target.value)}
              />
            </label>
            <label className="mini-field">
              <span>AC</span>
              <input
                type="number"
                min="0"
                className="num-input"
                value={ac}
                onChange={(e) => setAc(e.target.value)}
              />
            </label>
          </div>

          <div className="row">
            <label className="row muted">
              <input
                type="checkbox"
                checked={isHidden}
                onChange={(e) => setIsHidden(e.target.checked)}
              />
              Скрыть
            </label>
            <span className="spacer" />
            <button type="submit" disabled={disabled || !name.trim()}>
              Добавить
            </button>
          </div>
        </form>
      )}
    </aside>
  );
}