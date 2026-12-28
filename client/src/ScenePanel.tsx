import { useRef, useState, type ChangeEvent } from "react";
import type { Socket } from "socket.io-client";
import type { CombatStateView } from "../../src/types/combat";
import type { ActorView } from "../../src/types/dnd";
import type {
  ClientToServerEvents,
  ServerToClientEvents,
} from "../../src/types/events";
import type { MapStateView } from "../../src/types/map";
import { uploadImageFile } from "./upload";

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
  const [uploading, setUploading] = useState(false);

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
  const [tokenImageUrl, setTokenImageUrl] = useState("");
  const [tokenHidden, setTokenHidden] = useState(false);

  const newBgInputRef = useRef<HTMLInputElement | null>(null);
  const activeBgInputRef = useRef<HTMLInputElement | null>(null);
  const newTokenImgInputRef = useRef<HTMLInputElement | null>(null);
  const existingTokenImgInputRef = useRef<HTMLInputElement | null>(null);
  const uploadTargetTokenIdRef = useRef<string | null>(null);

  const scenes = mapState?.scenes ?? [];
  const activeScene = scenes.find((s) => s.id === mapState?.activeSceneId) ?? null;
  const tokens = mapState?.tokens ?? [];
  const disabled = !socket || !connected;

  async function runAck(
    promise: Promise<{ ok: true } | { ok: false; error: string }>,
    okText?: string
  ): Promise<boolean> {
    try {
      const ack = await promise;
      if (!ack.ok) {
        setStatus({ kind: "err", text: ack.error });
        return false;
      }
      if (okText) {
        setStatus({ kind: "ok", text: okText });
      } else {
        setStatus(null);
      }
      return true;
    } catch {
      setStatus({ kind: "err", text: "Нет ответа от сервера" });
      return false;
    }
  }

  async function handleUpload(
    e: ChangeEvent<HTMLInputElement>,
    onDone: (url: string) => Promise<void> | void
  ) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    setUploading(true);
    setStatus(null);
    try {
      const url = await uploadImageFile(file);
      await onDone(url);
    } catch (err) {
      setStatus({
        kind: "err",
        text: err instanceof Error ? err.message : "Ошибка загрузки изображения",
      });
    } finally {
      setUploading(false);
    }
  }

  async function handleCreateScene() {
    if (!socket || disabled) return;
    const ok = await runAck(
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
    if (ok) setBgUrl("");
  }

  async function handleSpawnToken() {
    if (!socket || disabled || !activeScene) return;
    const selectedActor = actors.find((a) => a.id === actorId);
    const ok = await runAck(
      socket.timeout(4000).emitWithAck("token:create", {
        sceneId: activeScene.id,
        actorId: selectedActor ? selectedActor.id : null,
        name: selectedActor ? selectedActor.name : tokenName,
        x: 1,
        y: 1,
        sizeCells: Math.min(4, Math.max(1, Number(sizeCells) || 1)),
        color: selectedActor ? undefined : tokenColor,
        imageUrl: tokenImageUrl.trim() || undefined,
        isHidden: tokenHidden,
      }),
      "Токен добавлен на карту"
    );
    if (ok) setTokenImageUrl("");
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

      {/* Скрытый инпут для замены картинки существующего токена */}
      <input
        ref={existingTokenImgInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        style={{ display: "none" }}
        onChange={(e) => {
          const targetId = uploadTargetTokenIdRef.current;
          uploadTargetTokenIdRef.current = null;
          if (!targetId || !socket) return;
          void handleUpload(e, (url) =>
            runAck(
              socket.timeout(4000).emitWithAck("token:update", {
                tokenId: targetId,
                imageUrl: url,
              }),
              "Картинка токена обновлена"
            ).then(() => undefined)
          );
        }}
      />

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

        {activeScene && (
          <div className="row">
            <button
              type="button"
              className="chip"
              disabled={disabled || uploading}
              onClick={() => activeBgInputRef.current?.click()}
            >
              {uploading ? "Загрузка..." : "Загрузить фон активной сцены"}
            </button>
            <input
              ref={activeBgInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              style={{ display: "none" }}
              onChange={(e) => {
                if (!socket || !activeScene) return;
                void handleUpload(e, (url) =>
                  runAck(
                    socket.timeout(4000).emitWithAck("scene:save", {
                      id: activeScene.id,
                      name: activeScene.name,
                      widthCells: activeScene.widthCells,
                      heightCells: activeScene.heightCells,
                      gridPx: activeScene.gridPx,
                      backgroundUrl: url,
                      setActive: true,
                    }),
                    "Фон активной сцены обновлён"
                  ).then(() => undefined)
                );
              }}
            />
          </div>
        )}
      </div>

      {activeScene && (
        <form className="sheet-subbox form"
          key={[activeScene.id, activeScene.gridPx, activeScene.gridOffsetX, activeScene.gridOffsetY, activeScene.gridOpacity].join("/")}
          onSubmit={e => {
            e.preventDefault();
            if (!socket) return;
            const form = new FormData(e.currentTarget);
            void runAck(socket.timeout(4000).emitWithAck("scene:save", {
              id: activeScene.id, name: activeScene.name, backgroundUrl: activeScene.backgroundUrl,
              widthCells: activeScene.widthCells, heightCells: activeScene.heightCells,
              gridPx: Number(form.get("size")), gridOpacity: Number(form.get("opacity")),
              gridOffsetX: Number(form.get("x")), gridOffsetY: Number(form.get("y")),
            }), "Сетка обновлена");
          }}>
          <strong>Сетка активной сцены</strong>
          <div className="row">
            <label className="mini-field">Клетка, px
              <input className="num-input" type="number" min={24} max={200} required name="size" defaultValue={activeScene.gridPx} />
            </label>
            <label className="mini-field">X, px
              <input className="num-input" type="number" min={-200} max={200} required name="x" defaultValue={activeScene.gridOffsetX} />
            </label>
            <label className="mini-field">Y, px
              <input className="num-input" type="number" min={-200} max={200} required name="y" defaultValue={activeScene.gridOffsetY} />
            </label>
            <label className="mini-field">Видимость, %
              <input className="num-input" type="number" min={0} max={100} required name="opacity" defaultValue={activeScene.gridOpacity} />
            </label>
          </div>
          <span className="muted">X и Y сдвигают сетку относительно фона. При 0% линии скрыты, привязка работает.</span>
          <button disabled={disabled}>Применить сетку</button>
        </form>
      )}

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
        <div className="row">
          <input
            type="text"
            value={bgUrl}
            onChange={(e) => setBgUrl(e.target.value)}
            placeholder="URL фона или кнопка справа"
            style={{ flex: 1, minWidth: "120px" }}
          />
          <button
            type="button"
            className="chip"
            disabled={disabled || uploading}
            onClick={() => newBgInputRef.current?.click()}
          >
            {uploading ? "..." : "Файл"}
          </button>
          <input
            ref={newBgInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            style={{ display: "none" }}
            onChange={(e) =>
              void handleUpload(e, (url) => {
                setBgUrl(url);
                setStatus({ kind: "ok", text: "Фон загружен, нажми «Создать сцену»" });
              })
            }
          />
        </div>
        <button type="submit" disabled={disabled || uploading || !sceneName.trim()}>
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
            <input
              type="text"
              value={tokenImageUrl}
              onChange={(e) => setTokenImageUrl(e.target.value)}
              placeholder="Картинка токена (необязательно)"
              style={{ flex: 1, minWidth: "120px" }}
            />
            <button
              type="button"
              className="chip"
              disabled={disabled || uploading}
              onClick={() => newTokenImgInputRef.current?.click()}
            >
              {uploading ? "..." : "Файл"}
            </button>
            <input
              ref={newTokenImgInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              style={{ display: "none" }}
              onChange={(e) =>
                void handleUpload(e, (url) => {
                  setTokenImageUrl(url);
                  setStatus({ kind: "ok", text: "Картинка токена загружена" });
                })
              }
            />
          </div>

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
              disabled={disabled || uploading || (!actorId && !tokenName.trim())}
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
                      disabled={disabled || uploading}
                      title="Загрузить картинку токена"
                      onClick={(e) => {
                        e.stopPropagation();
                        uploadTargetTokenIdRef.current = t.id;
                        existingTokenImgInputRef.current?.click();
                      }}
                    >
                      🖼
                    </button>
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

                  <details onClick={e => e.stopPropagation()}>
                    <summary className="muted">HP {t.hpCurrent ?? "—"}/{t.hpMax ?? "—"} · Изменить</summary>
                    <form className="row" key={`${t.hpCurrent}/${t.hpMax}`} onSubmit={e => {
                      e.preventDefault();
                      if (!socket || disabled) return;
                      const data = new FormData(e.currentTarget);
                      void runAck(socket.timeout(4000).emitWithAck("token:update", {
                        tokenId: t.id, hpCurrent: Number(data.get("current")), hpMax: Number(data.get("max")),
                      }), "HP обновлены");
                    }}>
                      <label className="mini-field">Текущие
                        <input type="number" className="num-input" name="current" required min={0} max={9999}
                          defaultValue={t.hpCurrent ?? ""} />
                      </label>
                      <label className="mini-field">Максимум
                        <input type="number" className="num-input" name="max" required min={1} max={9999}
                          defaultValue={t.hpMax ?? ""} />
                      </label>
                      <button className="chip" disabled={disabled}>Сохранить</button>
                    </form>
                  </details>

                  {/* Привязка к трекеру боя */}
                  <div className="row" onClick={(e) => e.stopPropagation()}>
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
