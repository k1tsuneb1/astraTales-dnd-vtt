import { useState } from "react";
import type { Socket } from "socket.io-client";
import type { ActorView } from "../../src/types/dnd";
import type {
  ClientToServerEvents,
  ServerToClientEvents,
} from "../../src/types/events";
import type { MapStateView } from "../../src/types/map";
import type { CombatStateView } from "../../src/types/combat";

type TypedSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

type Props = {
  socket: TypedSocket | null;
  connected: boolean;
  isGm: boolean;
  mapState: MapStateView | null;
  actors: ActorView[];
  selectedTokenId: string | null;
  onSelectToken: (id: string | null) => void;
  combatState: CombatStateView | null;
};

export function ScenePanel({
  socket,
  connected,
  isGm,
  mapState,
  actors,
  selectedTokenId,
  onSelectToken,
  combatState,
}: Props) {
  const [status, setStatus] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  // Форма создания сцены
  const [sceneName, setSceneName] = useState("Подземелье");
  const [widthCells, setWidthCells] = useState("24");
  const [heightCells, setHeightCells] = useState("18");
  const [gridPx, setGridPx] = useState("64");
  const [bgUrl, setBgUrl] = useState("");

  // Форма создания токена
  const [actorId, setActorId] = useState("");
  const [tokenName, setTokenName] = useState("Гоблин");
  const [sizeCells, setSizeCells] = useState("1");
  const [tokenColor, setTokenColor] = useState("#ef4444");
  const [tokenHidden, setTokenHidden] = useState(false);

  const scenes = mapState?.scenes ?? [];
  const activeScene = scenes.find((s) => s.id === mapState?.activeSceneId) ?? null;
  const tokens = mapState?.tokens ?? [];
  const disabled = !socket || !connected;

  async function runAck(promise: Promise<{ ok: true } | { ok: false; error: string }>, okText?: string) {
    try {
      const ack = await promise;
      if (!ack.ok) {
        setStatus({ kind: "err", text: ack.error });
      } else if (okText) {
        setStatus({ kind: "ok", text: okText });
      } else {
        setStatus(null);
      }
    } catch {
      setStatus({ kind: "err", text: "Нет ответа от сервера" });
    }
  }

  async function handleCreateScene() {
    if (!socket || disabled) return;
    await runAck(
      socket.timeout(4000).emitWithAck("scene:save", {
        name: sceneName,
        widthCells: Math.floor(Number(widthCells) || 20),
        heightCells: Math.floor(Number(heightCells) || 15),
        gridPx: Math.floor(Number(gridPx) || 64),
        backgroundUrl: bgUrl.trim() || null,
        setActive: true,
      }),
      "Сцена создана и активирована"
    );
  }

  async function handleSpawnToken() {
    if (!socket || disabled || !activeScene) return;
    const selectedActor = actors.find((a) => a.id === actorId);
    await runAck(
      socket.timeout(4000).emitWithAck("token:create", {
        sceneId: activeScene.id,
        actorId: selectedActor ? selectedActor.id : null,
        name: selectedActor ? selectedActor.name : tokenName,
        x: 1,
        y: 1,
        sizeCells: Math.min(4, Math.max(1, Number(sizeCells) || 1)),
        color: selectedActor ? undefined : tokenColor,
        isHidden: tokenHidden,
      }),
      "Токен добавлен на карту"
    );
  }

  if (!isGm) {
    return (
      <div className="form">
        <p className="muted">
          Активная сцена: <strong>{activeScene?.name ?? "не выбрана"}</strong>
        </p>
        <p className="muted">
          Управление: ЛКМ по своему токену — двигать; ЛКМ по фону / ПКМ — двигать карту; колесо — зум.
        </p>
      </div>
    );
  }

  return (
    <div className="form">
      {status && (
        <p className={status.kind === "err" ? "error" : "status-ok"}>{status.text}</p>
      )}

      {/* Список сцен */}
      <div className="sheet-subbox form">
        <strong>Сцены ({scenes.length})</strong>
        {scenes.length === 0 && <p className="muted">Сцен пока нет.</p>}
        {scenes.map((sc) => (
          <div key={sc.id} className="row">
            <button
              type="button"
              className={sc.isActive ? "chip chip--primary" : "chip"}
              disabled={disabled || sc.isActive}
              onClick={() =>
                void runAck(socket!.timeout(4000).emitWithAck("scene:activate", { sceneId: sc.id }))
              }
            >
              {sc.name} ({sc.widthCells}×{sc.heightCells})
            </button>
            <span className="spacer" />
            <button
              type="button"
              className="chip chip--danger"
              disabled={disabled}
              onClick={() =>
                void runAck(socket!.timeout(4000).emitWithAck("scene:delete", { sceneId: sc.id }))
              }
            >
              ×
            </button>
          </div>
        ))}
      </div>

      {/* Создание новой сцены */}
      <form
        className="sheet-subbox form"
        onSubmit={(e) => {
          e.preventDefault();
          void handleCreateScene();
        }}
      >
        <strong>Новая сцена</strong>
        <input
          type="text"
          value={sceneName}
          onChange={(e) => setSceneName(e.target.value)}
          placeholder="Название сцены"
        />
        <div className="row">
          <label className="mini-field">
            <span>Ширина</span>
            <input
              type="number"
              min="5"
              max="100"
              className="num-input"
              value={widthCells}
              onChange={(e) => setWidthCells(e.target.value)}
            />
          </label>
          <label className="mini-field">
            <span>Высота</span>
            <input
              type="number"
              min="5"
              max="100"
              className="num-input"
              value={heightCells}
              onChange={(e) => setHeightCells(e.target.value)}
            />
          </label>
          <label className="mini-field">
            <span>px/кл.</span>
            <input
              type="number"
              min="24"
              max="200"
              className="num-input"
              value={gridPx}
              onChange={(e) => setGridPx(e.target.value)}
            />
          </label>
        </div>
        <input
          type="text"
          value={bgUrl}
          onChange={(e) => setBgUrl(e.target.value)}
          placeholder="URL фона (https://... или /maps/cave.webp)"
        />
        <button type="submit" disabled={disabled || !sceneName.trim()}>
          Создать сцену
        </button>
      </form>

      {/* Туман войны */}
      {activeScene && (
        <div className="sheet-subbox form">
          <strong>Туман войны ({activeScene.fogCells.length} кл.)</strong>
          <div className="row">
            <button
              type="button"
              className="chip"
              disabled={disabled}
              onClick={() =>
                void runAck(
                  socket!.timeout(4000).emitWithAck("scene:fog", {
                    sceneId: activeScene.id,
                    mode: "fill",
                  })
                )
              }
            >
              Скрыть всё
            </button>
            <button
              type="button"
              className="chip chip--heal"
              disabled={disabled}
              onClick={() =>
                void runAck(
                  socket!.timeout(4000).emitWithAck("scene:fog", {
                    sceneId: activeScene.id,
                    mode: "clear",
                  })
                )
              }
            >
              Открыть всё
            </button>
          </div>
          <span className="muted">
            Точечно красить клетки можно кистями «+Туман / −Туман» слева.
          </span>
        </div>
      )}

      {/* Токены активной сцены */}
      {activeScene && (
        <div className="sheet-subbox form">
          <strong>Токены на сцене ({tokens.length})</strong>
          <select
            className="select-input"
            value={actorId}
            onChange={(e) => setActorId(e.target.value)}
          >
            <option value="">Без листа (простой токен)</option>
            {actors.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name} ({a.kind.toUpperCase()})
              </option>
            ))}
          </select>

          <div className="row">
            {!actorId && (
              <>
                <input
                  type="text"
                  value={tokenName}
                  onChange={(e) => setTokenName(e.target.value)}
                  placeholder="Имя"
                  style={{ flex: 1, minWidth: "100px" }}
                />
                <input
                  type="color"
                  value={tokenColor}
                  onChange={(e) => setTokenColor(e.target.value)}
                  title="Цвет рамки"
                />
              </>
            )}
            <select
              className="select-input"
              value={sizeCells}
              onChange={(e) => setSizeCells(e.target.value)}
            >
              <option value="1">1×1</option>
              <option value="2">2×2</option>
              <option value="3">3×3</option>
              <option value="4">4×4</option>
            </select>
            <label className="row muted">
              <input
                type="checkbox"
                checked={tokenHidden}
                onChange={(e) => setTokenHidden(e.target.checked)}
              />
              Скрыт
            </label>
            <button
              type="button"
              className="chip chip--primary"
              disabled={disabled || (!actorId && !tokenName.trim())}
              onClick={() => void handleSpawnToken()}
            >
              + Токен
            </button>
          </div>

          <div className="actor-list" style={{ maxHeight: "320px" }}>
            {tokens.map((t) => {
              const combatants = combatState?.combatants ?? [];
              const linked = combatants.find((c) => c.id === t.combatantId) ?? null;
              const isTurn =
                linked !== null && combatState?.activeCombatantId === linked.id;

              return (
                <div
                  key={t.id}
                  className={`token-list-row ${selectedTokenId === t.id ? "token-list-row--active" : ""}`}
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "stretch",
                    gap: "6px",
                    flexShrink: 0,
                  }}
                  onClick={() => onSelectToken(t.id)}
                >
                  <div className="row">
                    <span className="token-dot" style={{ background: t.color }} />
                    <span>{t.name}</span>
                    <span className="muted">
                      ({t.x},{t.y}) {t.sizeCells}×{t.sizeCells}
                    </span>
                    {isTurn && <span className="badge badge--gm">ХОД</span>}
                    <span className="spacer" />
                    <button
                      type="button"
                      className="chip"
                      disabled={disabled}
                      onClick={(e) => {
                        e.stopPropagation();
                        void runAck(
                          socket!.timeout(4000).emitWithAck("token:update", {
                            tokenId: t.id,
                            isHidden: !t.isHidden,
                          })
                        );
                      }}
                    >
                      {t.isHidden ? "Показ." : "Скр."}
                    </button>
                    <button
                      type="button"
                      className="chip chip--danger"
                      disabled={disabled}
                      onClick={(e) => {
                        e.stopPropagation();
                        void runAck(
                          socket!.timeout(4000).emitWithAck("token:delete", {
                            tokenId: t.id,
                          })
                        );
                      }}
                    >
                      ×
                    </button>
                  </div>

                  {/* Привязка к трекеру боя */}
                  <div
                    className="row"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <select
                      className="cond-select"
                      style={{ flex: 1, minWidth: "120px" }}
                      disabled={disabled}
                      value={t.combatantId ?? ""}
                      onChange={(e) => {
                        void runAck(
                          socket!.timeout(4000).emitWithAck("token:linkCombatant", {
                            tokenId: t.id,
                            combatantId: e.target.value || null,
                          })
                        );
                      }}
                    >
                      <option value="">Без привязки к бою</option>
                      {combatants.map((c) => (
                        <option key={c.id} value={c.id}>
                          В бою: {c.name} (иниц. {c.initiative})
                        </option>
                      ))}
                    </select>
                    {!linked && (
                      <button
                        type="button"
                        className="chip chip--primary"
                        disabled={disabled}
                        onClick={() =>
                          void runAck(
                            socket!.timeout(4000).emitWithAck("token:toCombat", {
                              tokenId: t.id,
                              initiativeMode: "roll",
                            }),
                            `${t.name} добавлен в трекер боя`
                          )
                        }
                        title="Создать участника в трекере с броском 1d20 и привязать к этому токену"
                      >
                        В бой
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}