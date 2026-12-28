import { useState } from "react";
import type { Socket } from "socket.io-client";
import type {
  CombatantView,
  CombatEdit,
  CombatStateView,
  HealthStatus,
  HpAction,
} from "../../src/types/combat";
import type { ActorKind, UserRole } from "../../src/types/dnd";
import type {
  ClientToServerEvents,
  ServerToClientEvents,
} from "../../src/types/events";
import type { TokenView } from "../../src/types/map";

type TypedSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

type Props = {
  socket: TypedSocket | null;
  connected: boolean;
  role: UserRole;
  ownedActorIds: string[];
  state: CombatStateView | null;
  tokens: TokenView[];
  selectedTokenId: string | null;
  onSelectToken: (tokenId: string | null) => void;
  targetCombatantId: string | null;
  onSelectTarget: (combatantId: string | null) => void;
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

export const CONDITION_PRESETS = [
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
  isTarget,
  isGm,
  disabled,
  linkedToken,
  isTokenSelected,
  allTokens,
  onSelectToken,
  onSelectTarget,
  onLinkToken,
  onHp,
  onDeathSave,
  onEdit,
  onToggleCondition,
  onToggleHidden,
  onRemove,
}: {
  item: CombatantView;
  isActive: boolean;
  isTarget: boolean;
  isGm: boolean;
  disabled: boolean;
  linkedToken: TokenView | null;
  isTokenSelected: boolean;
  allTokens: TokenView[];
  onSelectToken: (tokenId: string) => void;
  onSelectTarget: () => void;
  onLinkToken: (tokenId: string | null) => void;
  onHp: (action: HpAction) => void;
  onEdit: (edit: CombatEdit) => Promise<boolean>;
  onDeathSave?: () => void;
  onToggleCondition: (condition: string, rounds?: number) => void;
  onToggleHidden: () => void;
  onRemove: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [custom, setCustom] = useState("");
  const [rounds, setRounds] = useState("");
  const successes = item.deathSaves?.successes ?? 0;
  const failures = item.deathSaves?.failures ?? 0;
  const [amount, setAmount] = useState("5");
  const parsedAmount = Math.max(0, Math.floor(Number(amount) || 0));

  const hasNumbers = item.hpCurrent !== null && item.hpMax !== null;
  const hpPercent =
    item.hpCurrent !== null && item.hpMax !== null && item.hpMax > 0
      ? Math.max(0, Math.min(100, (item.hpCurrent / item.hpMax) * 100))
      : null;

  return (
    <article
      className={[
        "combatant",
        isActive ? "combatant--active" : "",
        isTarget ? "combatant--target" : "",
        item.isHidden ? "combatant--hidden" : "",
        isTokenSelected ? "combatant--token-selected" : "",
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
        <button
          type="button"
          className={`chip ${isTarget ? "chip--danger" : ""}`}
          onClick={onSelectTarget}
          title={
            isTarget
              ? "Снять выделение цели"
              : "Выбрать целью для бросков атаки и урона"
          }
        >
          {isTarget ? "Цель ✓" : "Цель"}
        </button>
        {isGm && (
          <>
            <button type="button" className="chip" disabled={disabled} onClick={() => setEditing(!editing)}>
              {editing ? "Отмена" : "Правка"}
            </button>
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

      {isGm && editing && (
        <form className="row" onSubmit={async e => {
          e.preventDefault();
          const fields = new FormData(e.currentTarget);
          const ok = await onEdit({
            combatantId: item.id, name: String(fields.get("name")),
            initiative: Number(fields.get("initiative")), hpMax: Number(fields.get("hpMax")),
            ac: fields.get("ac") === "" ? null : Number(fields.get("ac")),
          });
          if (ok) setEditing(false);
        }}>
          <label className="mini-field">Имя в бою
            <input name="name" type="text" defaultValue={item.name} required maxLength={64} />
          </label>
          <label className="mini-field">Инициатива
            <input name="initiative" className="num-input" type="number" defaultValue={item.initiative} required min={-20} max={100} />
          </label>
          <label className="mini-field">Макс. HP
            <input name="hpMax" className="num-input" type="number" defaultValue={item.hpMax ?? 1} required min={1} max={9999} />
          </label>
          <label className="mini-field">AC в бою
            <input name="ac" className="num-input" type="number" defaultValue={item.ac ?? ""} min={0} max={99} />
          </label>
          <button className="chip" disabled={disabled}>Сохранить</button>
        </form>
      )}

      {/* Полоса здоровья */}
      <div className="hp-row">
        <div className="hp-bar">
          {hpPercent !== null ? (
            <div
              className={`hp-fill hp-fill--${item.healthStatus}`}
              style={{ width: `${hpPercent}%` }}
            />
          ) : (
            <div
              className={`hp-fill hp-fill--${item.healthStatus} hp-fill--full`}
            />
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

      {item.kind === "pc" && item.hpCurrent === 0 && (
        <div className="row">
          {successes === 3 ? <strong>Стабилизация</strong> : failures === 3 ? <strong>Смерть</strong> : <>
            <span className="muted">Успехи {successes}/3 · Провалы {failures}/3</span>
            {onDeathSave && <button className="chip" disabled={disabled} onClick={onDeathSave}>
              Спасбросок от смерти
            </button>}
          </>}
        </div>
      )}

      {/* Состояния */}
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
              {cond}{Object.hasOwn(item.durations, cond) ? ` · ${item.durations[cond]} р.` : ""}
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
                  {item.conditions.includes(preset)
                    ? `Снять: ${preset}`
                    : preset}
                </option>
              ))}
            </select>
          )}
        </div>
      )}

      {isGm && (
        <details>
          <summary className="muted">Своё состояние</summary>
          <form className="row" onSubmit={e => {
            e.preventDefault();
            onToggleCondition(custom.trim(), rounds ? Number(rounds) : undefined);
            setCustom("");
            setRounds("");
          }}>
            <input type="text" placeholder="Название" aria-label="Состояние" maxLength={40}
              value={custom} onChange={e => setCustom(e.target.value)} style={{ width: "45%" }} />
            <input type="number" className="num-input" min={1} max={100} placeholder="Раунды"
              title="Снимается в конце собственного хода. Пустое поле — бессрочно"
              value={rounds} onChange={e => setRounds(e.target.value)} />
            <button className="chip" disabled={disabled || !custom.trim() || item.conditions.includes(custom.trim())}>
              Добавить
            </button>
          </form>
        </details>
      )}

      {/* Быстрые кнопки урона / лечения / временных хитов */}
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

      {/* Связь с токеном на активной сцене */}
      {(linkedToken || (isGm && allTokens.length > 0)) && (
        <div className="row">
          {linkedToken ? (
            <>
              <button
                type="button"
                className={`chip ${isTokenSelected ? "chip--primary" : ""}`}
                onClick={() => onSelectToken(linkedToken.id)}
                title="Выделить токен на карте"
              >
                Токен: {linkedToken.name} ({linkedToken.x},{linkedToken.y})
              </button>
              {isGm && (
                <button
                  type="button"
                  className="chip chip--danger"
                  disabled={disabled}
                  onClick={() => onLinkToken(null)}
                  title="Отвязать токен от этого участника"
                >
                  Отвязать
                </button>
              )}
            </>
          ) : (
            isGm && (
              <select
                className="cond-select"
                value=""
                disabled={disabled}
                onChange={(e) => {
                  if (e.target.value) onLinkToken(e.target.value);
                }}
              >
                <option value="">+ привязать токен на карте</option>
                {allTokens.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name} ({t.x},{t.y}){t.combatantId ? " · привязан" : ""}
                  </option>
                ))}
              </select>
            )
          )}
        </div>
      )}
    </article>
  );
}

export function CombatTracker({
  socket,
  connected,
  role,
  ownedActorIds,
  state,
  tokens,
  selectedTokenId,
  onSelectToken,
  targetCombatantId,
  onSelectTarget,
}: Props) {
  const isGm = role === "gm";
  const [error, setError] = useState<string | null>(null);

  const [name, setName] = useState("");
  const [kind, setKind] = useState<ActorKind>("monster");
  const [initiative, setInitiative] = useState("10");
  const [hpMax, setHpMax] = useState("15");
  const [ac, setAc] = useState("13");
  const [isHidden, setIsHidden] = useState(false);

  const disabled = !socket || !connected;

  function handleAck(ack: { ok: true } | { ok: false; error: string }) {
    setError(ack.ok ? null : ack.error);
  }

  function handleRequestError(err: unknown) {
    setError(
      err instanceof Error
        ? `Нет ответа от сервера: ${err.message}`
        : "Нет ответа от сервера"
    );
  }

  async function handleAdd() {
    if (!socket || disabled) return;
    setError(null);

    try {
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
      handleRequestError(err);
    }
  }

  const combatants = state?.combatants ?? [];
  const undoCount = state?.undoCount ?? 0;

  return (
    <aside className="card tracker">
      <div className="row">
        <strong>Трекер боя</strong>
        <span className="badge">Раунд {state?.round ?? 1}</span>
        <span className={`badge ${state?.isActive ? "badge--online" : ""}`}>
          {state?.isActive ? "Идёт" : "Пауза"}
        </span>
        {isGm && (
          <>
            <span className="spacer" />
            <button
              type="button"
              className="chip"
              disabled={disabled || !state?.canUndo}
              title={
                state?.undoLabel
                  ? `Отменить: ${state.undoLabel}`
                  : "Нет действий для отмены"
              }
              onClick={() =>
                void socket
                  ?.timeout(4000)
                  .emitWithAck("combat:undo")
                  .then(handleAck)
                  .catch(handleRequestError)
              }
            >
              ↩ Отменить{undoCount > 0 ? ` (${undoCount})` : ""}
            </button>
          </>
        )}
      </div>

      {isGm && (
        <div className="row">
          <button
            type="button"
            className="chip"
            disabled={disabled}
            title="Пауза блокирует перемещение токенов игроками даже при пустом трекере"
            onClick={() =>
              void socket
                ?.timeout(4000)
                .emitWithAck("combat:toggleActive", {
                  active: !(state?.isActive ?? false),
                })
                .then(handleAck)
                .catch(handleRequestError)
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
                ?.timeout(4000)
                .emitWithAck("combat:turn", { direction: "prev" })
                .then(handleAck)
                .catch(handleRequestError)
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
                ?.timeout(4000)
                .emitWithAck("combat:turn", { direction: "next" })
                .then(handleAck)
                .catch(handleRequestError)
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
              void socket
                ?.timeout(4000)
                .emitWithAck("combat:clear")
                .then(handleAck)
                .catch(handleRequestError)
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
        {combatants.map((item) => {
          const linkedToken =
            tokens.find((t) => t.combatantId === item.id) ?? null;
          const isTarget = targetCombatantId === item.id;
          return (
            <CombatantCard
              key={item.id}
              item={item}
              isActive={state?.activeCombatantId === item.id}
              isTarget={isTarget}
              isGm={isGm}
              disabled={disabled}
              linkedToken={linkedToken}
              isTokenSelected={
                linkedToken !== null && selectedTokenId === linkedToken.id
              }
              allTokens={tokens}
              onSelectToken={(tokenId) => onSelectToken(tokenId)}
              onSelectTarget={() => onSelectTarget(isTarget ? null : item.id)}
              onLinkToken={(tokenId) => {
                if (tokenId === null) {
                  if (!linkedToken) return;
                  void socket
                    ?.timeout(4000)
                    .emitWithAck("token:linkCombatant", {
                      tokenId: linkedToken.id,
                      combatantId: null,
                    })
                    .then(handleAck)
                    .catch(handleRequestError);
                } else {
                  void socket
                    ?.timeout(4000)
                    .emitWithAck("token:linkCombatant", {
                      tokenId,
                      combatantId: item.id,
                    })
                    .then(handleAck)
                    .catch(handleRequestError);
                }
              }}
              onHp={(action) =>
                void socket
                  ?.timeout(4000)
                  .emitWithAck("combat:hp", { combatantId: item.id, action })
                  .then(handleAck)
                  .catch(handleRequestError)
              }
              onEdit={async edit => {
                if (!socket) return false;
                try {
                  const ack = await socket.timeout(4000).emitWithAck("combat:edit", edit);
                  handleAck(ack);
                  return ack.ok;
                } catch (err) {
                  handleRequestError(err);
                  return false;
                }
              }}
              onDeathSave={isGm || (item.actorId && ownedActorIds.includes(item.actorId))
                ? () => void socket?.timeout(4000).emitWithAck("combat:deathSave", { combatantId: item.id })
                    .then(handleAck).catch(handleRequestError)
                : undefined}
              onToggleCondition={(condition, rounds) =>
                void socket
                  ?.timeout(4000)
                  .emitWithAck("combat:toggleCondition", {
                    combatantId: item.id,
                    condition, rounds,
                  })
                  .then(handleAck)
                  .catch(handleRequestError)
              }
              onToggleHidden={() =>
                void socket
                  ?.timeout(4000)
                  .emitWithAck("combat:toggleHidden", { combatantId: item.id })
                  .then(handleAck)
                  .catch(handleRequestError)
              }
              onRemove={() =>
                void socket
                  ?.timeout(4000)
                  .emitWithAck("combat:remove", { combatantId: item.id })
                  .then(handleAck)
                  .catch(handleRequestError)
              }
            />
          );
        })}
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
