import type { StartAim } from "./AreaAim";
import { SpellBook } from "./SpellBook";
import type { Socket } from "socket.io-client";
import {
  ABILITIES,
  SKILLS,
  createDefaultActorData,
  formatMod,
  getAbilityMod,
  getArmorClass,
  getPassivePerception,
  getProficiencyBonus,
  getSaveBonus,
  getSkillBonus,
  getSpellAttackBonus,
  getSpellSaveDc,
  type AbilityKey,
  type ActorAttack,
  type ActorData,
  type ActorKind,
  type ActorView,
  type InventoryItem,
  type SkillKey,
  type SkillProficiency,
} from "../../src/types/dnd";
import type {
  ClientToServerEvents,
  RollAck,
  ServerToClientEvents,
  SessionUser,
} from "../../src/types/events";
import { useEffect, useRef, useState, type ChangeEvent } from "react";
import {
  lssToActorDraft,
  parseLongStoryShortJson,
} from "../../src/engine/importLss";
import { mirrorRemoteImage, uploadImageFile } from "./upload";
import { weaponRolls } from "../../src/engine/attack";
import type { CombatantView } from "../../src/types/combat";
import type { RollCreateMeta } from "../../src/types/events";

type TypedSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

export type SheetProps = {
  request?: { actorId: string; book: boolean };
  socket: TypedSocket | null;
  connected: boolean;
  currentUser: SessionUser;
  actors: ActorView[];
  targetCombatant: CombatantView | null;
  combatants: CombatantView[];
  onArea?: StartAim;
  selectTarget: (id: string | null) => void;
  onRoll: (
    expression: string,
    label: string,
    isSecret?: boolean,
    meta?: RollCreateMeta
  ) => Promise<RollAck | null>;
};

type DraftMeta = {
  id?: string;
  name: string;
  kind: ActorKind;
  isHidden: boolean;
  data: ActorData;
};

const KIND_LABELS: Record<ActorKind, string> = {
  pc: "PC",
  npc: "NPC",
  monster: "MON",
};

function makeLocalId(): string {
  return crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`;
}

function actorToDraft(actor: ActorView): DraftMeta {
  return {
    id: actor.id,
    name: actor.name,
    kind: actor.kind,
    isHidden: actor.isHidden,
    // Клонируем JSON, чтобы правки формы не мутировали state из пропсов
    data: structuredClone(actor.data),
  };
}

export function CharacterSheet({
  request,
  socket,
  connected,
  currentUser,
  actors,
  targetCombatant,
  combatants,
  onArea,
  selectTarget,
  onRoll,
}: SheetProps) {
  const [bookOpen, setBookOpen] = useState(false);
  const [attackMode, setAttackMode] = useState<"normal" | "adv" | "dis">("normal");
  const isGm = currentUser.role === "gm";
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<DraftMeta | null>(null);
  const [dirty, setDirty] = useState(false);

  const [status, setStatus] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const layoutRef = useRef<HTMLDivElement>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const portraitInputRef = useRef<HTMLInputElement | null>(null);
  const [uploadingPortrait, setUploadingPortrait] = useState(false);

  // Поля формы отправки в бой (для GM)
  const [copyCount, setCopyCount] = useState("1");
  const [initMode, setInitMode] = useState<"roll" | "manual" | "group">("roll");
  const [manualInit, setManualInit] = useState("10");

  // Если сервер обновил актёра (например, после отдыха) и у пользователя нет несохранённых правок — подтягиваем свежие данные
  useEffect(() => {
    if (!selectedId) {
      if (!draft && actors.length > 0) {
        const first = actors[0];
        setSelectedId(first.id);
        setDraft(actorToDraft(first));
      }
      return;
    }

    const found = actors.find((a) => a.id === selectedId);
    if (!found) {
      setSelectedId(null);
      setDraft(null);
      setDirty(false);
      return;
    }

    if (!dirty) {
      setDraft(actorToDraft(found));
    } else if (draft?.id === found.id && draft.data.slotRevision !== found.data.slotRevision) {
      const { spellSlots, pactSlots, slotRevision } = found.data;
      setDraft(prev => prev && { ...prev, data: { ...prev.data, spellSlots, pactSlots, slotRevision } });
      setStatus({ kind: "ok", text: "Расход ячеек обновлён с сервера. Проверь ячейки перед сохранением." });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [actors, selectedId, dirty]);

  const selectedActor = selectedId
    ? actors.find((a) => a.id === selectedId) ?? null
    : null;

  // Может ли текущий пользователь редактировать открытый лист
  const canEdit =
    draft !== null &&
    (!draft.id || isGm || selectedActor?.ownerId === currentUser.id);

  function updateData(updater: (prev: ActorData) => ActorData) {
    setDraft((prev) => (prev ? { ...prev, data: updater(prev.data) } : prev));
    setDirty(true);
    setStatus(null);
  }

  function startNew(kind: ActorKind) {
    setSelectedId(null);
    setDraft({
      name: kind === "pc" ? "Новый герой" : kind === "npc" ? "Новый NPC" : "Гоблин",
      kind,
      isHidden: isGm && kind !== "pc",
      data: createDefaultActorData(),
    });
    setDirty(true);
    setStatus(null);
  }

  async function handleImportLss(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    // Сбрасываем value, чтобы можно было повторно выбрать тот же файл
    e.target.value = "";
    if (!file) return;

    if (
      dirty &&
      !window.confirm(
        "Есть несохранённые изменения. Импортировать новый лист без сохранения?"
      )
    ) {
      return;
    }

    try {
      const rawText = await file.text();
      const parsed = parseLongStoryShortJson(rawText);
      const imported = lssToActorDraft(parsed);
      let mirroredLocally = false;
      if (imported.data.portraitUrl) {
        try {
          const parsedAvatar = new URL(imported.data.portraitUrl);
          if (parsedAvatar.hostname.toLowerCase() === "hotbox.longstoryshort.app") {
            imported.data.portraitUrl = await mirrorRemoteImage(
              imported.data.portraitUrl
            );
            mirroredLocally = true;
          }
        } catch {
          // Оставляем внешнюю ссылку как запасной вариант
        }
      }
      setSelectedId(null);
      setDraft({
        name: imported.name,
        kind: "pc",
        isHidden: false,
        data: imported.data,
      });
      setDirty(true);
      setStatus({
        kind: "ok",
        text: `Импортирован «${imported.name}» из Long Story Short${mirroredLocally ? " (аватар сохранён локально)" : ""}. Проверь поля и нажми «Сохранить *».`,
      });
    } catch (err) {
      setStatus({
        kind: "err",
        text:
          err instanceof Error
            ? `Ошибка импорта LSS: ${err.message}`
            : "Не удалось импортировать файл LSS",
      });
    }
  }

  function selectActor(actor: ActorView) {
    if (dirty && !window.confirm("Есть несохранённые изменения. Переключиться без сохранения?")) {
      return false;
    }
    setSelectedId(actor.id);
    setDraft(actorToDraft(actor));
    setDirty(false);
    setStatus(null);
    return true;
  }

  useEffect(() => {
    if (!request) return;
    const actor = actors.find(a => a.id === request.actorId);
    if (actor && (draft?.id === actor.id || selectActor(actor))) {
      setBookOpen(request.book);
      layoutRef.current?.closest(".floating-panel-body")?.scrollTo(0, 0);
    }
    // Переключаем вкладку только по запросу с карты.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request]);

  async function handleUploadPortrait(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !canEdit) return;

    setUploadingPortrait(true);
    setStatus(null);
    try {
      const url = await uploadImageFile(file);
      updateData((d) => ({ ...d, portraitUrl: url }));
      setStatus({
        kind: "ok",
        text: "Портрет загружен. Нажми «Сохранить *», чтобы закрепить его.",
      });
    } catch (err) {
      setStatus({
        kind: "err",
        text: err instanceof Error ? err.message : "Ошибка загрузки портрета",
      });
    } finally {
      setUploadingPortrait(false);
    }
  }

  async function handleSave() {
    if (!socket || !connected || !draft || !canEdit || busy) return;
    setBusy(true);
    setStatus(null);
    try {
      const ack = await socket.timeout(4000).emitWithAck("actor:save", {
        id: draft.id,
        name: draft.name,
        kind: draft.kind,
        isHidden: isGm ? draft.isHidden : undefined,
        data: {
          ...draft.data,
          proficiencyBonus: getProficiencyBonus(draft.data.level),
        },
      });
      if (!ack.ok) {
        setStatus({ kind: "err", text: ack.error });
        return;
      }
      setSelectedId(ack.actorId);
      setDraft((prev) => (prev ? { ...prev, id: ack.actorId } : prev));
      setDirty(false);
      setStatus({ kind: "ok", text: "Лист сохранён" });
    } catch {
      setStatus({ kind: "err", text: "Нет ответа от сервера" });
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete() {
    if (!socket || !connected || !draft?.id || !canEdit || busy) return;
    if (!window.confirm(`Удалить лист «${draft.name}»?`)) return;
    setBusy(true);
    try {
      const ack = await socket.timeout(4000).emitWithAck("actor:delete", {
        actorId: draft.id,
      });
      if (!ack.ok) {
        setStatus({ kind: "err", text: ack.error });
        return;
      }
      setSelectedId(null);
      setDraft(null);
      setDirty(false);
      setStatus({ kind: "ok", text: "Лист удалён" });
    } catch {
      setStatus({ kind: "err", text: "Нет ответа от сервера" });
    } finally {
      setBusy(false);
    }
  }

  async function handleRest(kind: "short" | "long" | "hitDie") {
    if (!socket || !connected || !draft?.id || busy) return;
    if (dirty) {
      setStatus({ kind: "err", text: "Сначала сохрани изменения на листе" });
      return;
    }
    setBusy(true);
    setStatus(null);
    try {
      const ack = await socket.timeout(4000).emitWithAck("actor:rest", {
        actorId: draft.id,
        kind,
      });
      setStatus({ kind: ack.ok ? "ok" : "err", text: ack.ok ? ack.message : ack.error });
    } catch {
      setStatus({ kind: "err", text: "Нет ответа от сервера" });
    } finally {
      setBusy(false);
    }
  }

  async function handleSendToCombat() {
    if (!socket || !connected || !draft?.id || !isGm || busy) return;
    if (dirty) {
      setStatus({ kind: "err", text: "Сначала сохрани изменения на листе" });
      return;
    }
    setBusy(true);
    setStatus(null);
    try {
      const count = Math.min(10, Math.max(1, Math.floor(Number(copyCount) || 1)));
      const ack = await socket.timeout(4000).emitWithAck("actor:toCombat", {
        actorId: draft.id,
        count,
        initiativeMode: initMode,
        initiative: initMode === "manual" ? Math.floor(Number(manualInit) || 0) : undefined,
      });
      setStatus({
        kind: ack.ok ? "ok" : "err",
        text: ack.ok
          ? `Отправлено в трекер боя: ${count} шт.`
          : ack.error,
      });
    } catch {
      setStatus({ kind: "err", text: "Нет ответа от сервера" });
    } finally {
      setBusy(false);
    }
  }

  async function quickRoll(
    expression: string,
    label: string,
    meta?: RollCreateMeta
  ) {
    if (!draft) return;
    const isSecret = isGm && draft.isHidden;
    const ack = await onRoll(
      expression,
      `${draft.name} — ${label}`,
      isSecret,
      meta
    );
    if (!ack) return;
    if (ack.ok) {
      const check = ack.entry.payload.attackCheck;
      const outcomeText = check
        ? check.outcome === "crit"
          ? " · КРИТ!"
          : check.outcome === "hit"
            ? " · Попадание"
            : check.outcome === "miss"
              ? " · Промах"
              : check.outcome === "fumble"
                ? " · Фамбл (1)"
                : ""
        : "";
      setStatus({
        kind: "ok",
        text: `${label}: ${ack.entry.payload.result?.total} (${expression})${outcomeText}`,
      });
    } else {
      setStatus({ kind: "err", text: ack.error });
    }
  }

  function cycleSkillProf(skillKey: SkillKey) {
    if (!canEdit) return;
    updateData((d) => {
      const current = d.skills?.[skillKey] ?? 0;
      const next = ((current + 1) % 3) as SkillProficiency;
      return { ...d, skills: { ...d.skills, [skillKey]: next } };
    });
  }

  function updateSlotPool(level: number, field: "current" | "max", raw: number) {
    const val = Math.min(20, Math.max(0, Math.floor(raw || 0)));
    updateData((d) => {
      const slots = { ...(d.spellSlots ?? {}) };
      const existing = slots[level] ?? { current: 0, max: 0 };
      const next = { ...existing, [field]: val };
      if (field === "max" && next.current > next.max) next.current = next.max;
      if (field === "current" && next.current > next.max) next.max = next.current;
      slots[level] = next;
      return { ...d, spellSlots: slots };
    });
  }

  function addAttack() {
    const attack: ActorAttack = {
      id: makeLocalId(),
      name: "Длинный меч",
      ability: "str",
      proficient: true,
      bonusFlat: 0,
      damageDice: "1d8",
      damageType: "рубящий",
    };
    updateData((d) => ({ ...d, attacks: [...(d.attacks ?? []), attack] }));
  }

  function addItem() {
    const item: InventoryItem = { id: makeLocalId(), name: "Зелье лечения", qty: 1, weight: 0.5 };
    updateData((d) => ({ ...d, inventory: [...(d.inventory ?? []), item] }));
  }

  // Вычисляемые поля D&D 5e
  const prof = draft ? getProficiencyBonus(draft.data.level) : 2;
  const passivePerc = draft ? getPassivePerception(draft.data) : 10;
  const spellDc = draft ? getSpellSaveDc(draft.data) : null;
  const spellAtk = draft ? getSpellAttackBonus(draft.data) : null;
  const hitDice = draft?.data.hitDice ?? { die: 8, current: 1, max: 1 };
  const currency = draft?.data.currency ?? { cp: 0, sp: 0, gp: 0, pp: 0 };

  return (
    <div ref={layoutRef} className="sheet-layout">
      {/* Левая колонка: список персонажей / шаблонов */}
      <aside className="card sheet-sidebar">
        <div className="row">
          <strong>Персонажи</strong>
          <span className="spacer" />
          <span className="badge">{actors.length}</span>
        </div>

        <div className="row">
          <button type="button" className="chip chip--primary" onClick={() => startNew("pc")}>
            + PC
          </button>
          {isGm && (
            <>
              <button type="button" className="chip" onClick={() => startNew("npc")}>
                + NPC
              </button>
              <button type="button" className="chip" onClick={() => startNew("monster")}>
                + MON
              </button>
            </>
          )}
          <button
            type="button"
            className="chip"
            onClick={() => importInputRef.current?.click()}
            title="Загрузить JSON-файл персонажа из Long Story Short"
          >
            Импорт LSS
          </button>
          <input
            ref={importInputRef}
            type="file"
            accept=".json,application/json"
            style={{ display: "none" }}
            onChange={(e) => void handleImportLss(e)}
          />
        </div>

        <div className="actor-list">
          {actors.length === 0 && (
            <p className="muted">Пока пусто. Создай первого персонажа кнопкой выше.</p>
          )}
          {actors.map((actor) => (
            <button
              key={actor.id}
              type="button"
              className={`actor-item ${selectedId === actor.id ? "actor-item--active" : ""}`}
              onClick={() => selectActor(actor)}
            >
              <div className="row">
                <strong>{actor.name}</strong>
                <span className="spacer" />
                <span className={`badge badge--kind-${actor.kind}`}>
                  {KIND_LABELS[actor.kind]}
                </span>
              </div>
              <div className="muted">
                Ур. {actor.data.level}
                {actor.data.className ? ` · ${actor.data.className}` : ""} · HP{" "}
                {actor.data.hp.current}/{actor.data.hp.max}
                {actor.isHidden ? " · СКРЫТ" : ""}
              </div>
            </button>
          ))}
        </div>
      </aside>

      {/* Правая колонка: сам лист персонажа */}
      <section className="card sheet-main">
        {!draft ? (
          <p className="muted">Выбери лист слева или создай новый.</p>
        ) : (
          <div className="sheet-sections">
            {/* Шапка */}
            <div className="row">
              {draft.data.portraitUrl && (
                <img
                  src={draft.data.portraitUrl}
                  alt={draft.name}
                  className="sheet-portrait"
                />
              )}
              <input
                type="text"
                value={draft.name}
                disabled={!canEdit}
                onChange={(e) => {
                  setDraft({ ...draft, name: e.target.value });
                  setDirty(true);
                }}
                style={{ fontSize: "18px", fontWeight: 700, flex: 1, minWidth: "160px" }}
              />
              {isGm && (
                <select
                  className="select-input"
                  value={draft.kind}
                  onChange={(e) => {
                    setDraft({ ...draft, kind: e.target.value as ActorKind });
                    setDirty(true);
                  }}
                >
                  <option value="pc">PC</option>
                  <option value="npc">NPC</option>
                  <option value="monster">MON</option>
                </select>
              )}
              {isGm && (
                <label className="row muted">
                  <input
                    type="checkbox"
                    checked={draft.isHidden}
                    onChange={(e) => {
                      setDraft({ ...draft, isHidden: e.target.checked });
                      setDirty(true);
                    }}
                  />
                  Скрыт
                </label>
              )}
              {canEdit && (
                <button
                  type="button"
                  disabled={!connected || busy}
                  onClick={() => void handleSave()}
                >
                  {dirty ? "Сохранить *" : "Сохранить"}
                </button>
              )}
              {canEdit && draft.id && (
                <button
                  type="button"
                  className="chip chip--danger"
                  disabled={!connected || busy}
                  onClick={() => void handleDelete()}
                >
                  Удалить
                </button>
              )}
            </div>

            {status && (
              <p className={status.kind === "err" ? "error" : "status-ok"}>
                {status.text}
              </p>
            )}

            <div className="row">
              {selectedActor && <span className="muted">Владелец · {selectedActor.ownerName ?? "не назначен"}</span>}
              {!canEdit && <span className="badge">Только просмотр</span>}
              <button className={bookOpen ? "chip" : "chip chip--primary"} aria-pressed={!bookOpen}
                onClick={() => setBookOpen(false)}>Лист</button>
              <button className={bookOpen ? "chip chip--primary" : "chip"} aria-pressed={bookOpen}
                onClick={() => setBookOpen(true)}>Книга заклинаний ({draft.data.spells?.length ?? 0})</button>
            </div>
            {!bookOpen && <>
            {/* Отправка в трекер боя (только мастер) */}
            {isGm && draft.id && (
              <div className="row sheet-subbox">
                <span className="muted">В трекер боя:</span>
                <label className="row muted">
                  Копий
                  <input
                    type="number"
                    min="1"
                    max="10"
                    className="num-input"
                    value={copyCount}
                    onChange={(e) => setCopyCount(e.target.value)}
                  />
                </label>
                <select
                  className="select-input"
                  value={initMode}
                  onChange={(e) => setInitMode(e.target.value as "roll" | "manual" | "group")}
                >
                  <option value="roll">Авто-иниц. (1d20+ЛОВ)</option>
                  <option value="group">Один бросок на группу</option>
                  <option value="manual">Вручную</option>
                </select>
                {initMode === "manual" && (
                  <input
                    type="number"
                    className="num-input"
                    value={manualInit}
                    onChange={(e) => setManualInit(e.target.value)}
                  />
                )}
                <button
                  type="button"
                  className="chip chip--primary"
                  disabled={!connected || busy}
                  onClick={() => void handleSendToCombat()}
                >
                  Отправить в бой
                </button>
              </div>
            )}

            {/* Основные поля и производные показатели */}
            <div className="sheet-grid-top">
              <label className="mini-field">
                <span>Класс / роль</span>
                <input
                  type="text"
                  disabled={!canEdit}
                  value={draft.data.className ?? ""}
                  onChange={(e) =>
                    updateData((d) => ({ ...d, className: e.target.value }))
                  }
                  placeholder="Воин, Колдун..."
                />
              </label>
              <label className="mini-field">
                <span>Уровень</span>
                <input
                  type="number"
                  min="1"
                  max="20"
                  disabled={!canEdit}
                  className="num-input"
                  value={draft.data.level}
                  onChange={(e) =>
                    updateData((d) => ({
                      ...d,
                      level: Math.min(20, Math.max(1, Math.floor(Number(e.target.value) || 1))),
                    }))
                  }
                />
              </label>
              <div className="mini-field">
                <label htmlFor="sheet-ac">AC</label>
                <input id="sheet-ac" type="number" min={0} max={99} className="num-input"
                  disabled={!canEdit || draft.data.unarmored}
                  value={getArmorClass(draft.data)}
                  onChange={e => updateData(d => ({ ...d, ac: Math.max(0, Math.floor(Number(e.target.value) || 0)) }))}
                />
                <label title="Без доспехов">
                  <input type="checkbox" disabled={!canEdit} checked={draft.data.unarmored ?? false}
                    onChange={e => updateData(d => ({ ...d, unarmored: e.target.checked }))} />
                  10 + ЛОВ
                </label>
              </div>
              <label className="mini-field">
                <span>Скорость (фт)</span>
                <input
                  type="number"
                  disabled={!canEdit}
                  className="num-input"
                  value={draft.data.speedFt}
                  onChange={(e) =>
                    updateData((d) => ({
                      ...d,
                      speedFt: Math.max(0, Math.floor(Number(e.target.value) || 0)),
                    }))
                  }
                />
              </label>
              <label className="mini-field">
                <span>Истощение (0–6)</span>
                <input
                  type="number"
                  min="0"
                  max="6"
                  disabled={!canEdit}
                  className="num-input"
                  value={draft.data.exhaustion ?? 0}
                  onChange={(e) =>
                    updateData((d) => ({
                      ...d,
                      exhaustion: Math.min(6, Math.max(0, Math.floor(Number(e.target.value) || 0))),
                    }))
                  }
                />
              </label>
            </div>

            <div className="row">
              <span className="badge">БМ: {formatMod(prof)}</span>
              <span className="badge">Пассив. внимат.: {passivePerc}</span>
              <button
                type="button"
                className="chip"
                onClick={() => {
                  const dexMod = getAbilityMod(draft.data.abilities.dex);
                  void quickRoll(`1d20${formatMod(dexMod)}`, "Инициатива");
                }}
              >
                Инициатива {formatMod(getAbilityMod(draft.data.abilities.dex))}
              </button>
              <label className="row muted" style={{ flex: 1, minWidth: "150px" }}>
                  Портрет URL
                  <input
                    type="text"
                    disabled={!canEdit}
                    value={draft.data.portraitUrl ?? ""}
                    onChange={(e) =>
                      updateData((d) => ({ ...d, portraitUrl: e.target.value }))
                    }
                    placeholder="https://... или файл справа"
                    style={{ flex: 1, minWidth: "100px" }}
                  />
                </label>
              {canEdit && (
                  <>
                    <button
                      type="button"
                      className="chip"
                      disabled={uploadingPortrait}
                      onClick={() => portraitInputRef.current?.click()}
                    >
                      {uploadingPortrait ? "..." : "Загрузить"}
                    </button>
                    <input
                      ref={portraitInputRef}
                      type="file"
                      accept="image/png,image/jpeg,image/webp,image/gif"
                      style={{ display: "none" }}
                      onChange={(e) => void handleUploadPortrait(e)}
                    />
                  </>
                )}
            </div>

            {/* HP, кости хитов и отдых */}
            <div className="sheet-subbox form">
              <div className="row">
                <strong>Здоровье и отдых</strong>
                <span className="spacer" />
                {canEdit && draft.id && (
                  <>
                    <button
                      type="button"
                      className="chip chip--heal"
                      disabled={!connected || busy || hitDice.current <= 0}
                      onClick={() => void handleRest("hitDie")}
                    >
                      Потратить 1d{hitDice.die}
                    </button>
                    <button
                      type="button"
                      className="chip"
                      disabled={!connected || busy}
                      onClick={() => void handleRest("short")}
                    >
                      Короткий отдых
                    </button>
                    <button
                      type="button"
                      className="chip chip--primary"
                      disabled={!connected || busy}
                      onClick={() => void handleRest("long")}
                    >
                      Длинный отдых
                    </button>
                  </>
                )}
              </div>

              <div className="row">
                <label className="mini-field">
                  <span>HP текущ.</span>
                  <input
                    type="number"
                    min="0"
                    disabled={!canEdit}
                    className="num-input"
                    value={draft.data.hp.current}
                    onChange={(e) =>
                      updateData((d) => ({
                        ...d,
                        hp: { ...d.hp, current: Math.max(0, Math.floor(Number(e.target.value) || 0)) },
                      }))
                    }
                  />
                </label>
                <label className="mini-field">
                  <span>HP макс.</span>
                  <input
                    type="number"
                    min="1"
                    disabled={!canEdit}
                    className="num-input"
                    value={draft.data.hp.max}
                    onChange={(e) =>
                      updateData((d) => ({
                        ...d,
                        hp: { ...d.hp, max: Math.max(1, Math.floor(Number(e.target.value) || 1)) },
                      }))
                    }
                  />
                </label>
                <label className="mini-field">
                  <span>Врем. HP</span>
                  <input
                    type="number"
                    min="0"
                    disabled={!canEdit}
                    className="num-input"
                    value={draft.data.hp.temp}
                    onChange={(e) =>
                      updateData((d) => ({
                        ...d,
                        hp: { ...d.hp, temp: Math.max(0, Math.floor(Number(e.target.value) || 0)) },
                      }))
                    }
                  />
                </label>
                <label className="mini-field">
                  <span>Кость хитов</span>
                  <select
                    className="select-input"
                    disabled={!canEdit}
                    value={hitDice.die}
                    onChange={(e) =>
                      updateData((d) => ({
                        ...d,
                        hitDice: { ...hitDice, die: Number(e.target.value) },
                      }))
                    }
                  >
                    {[6, 8, 10, 12].map((die) => (
                      <option key={die} value={die}>d{die}</option>
                    ))}
                  </select>
                </label>
                <label className="mini-field">
                  <span>Остаток к.х.</span>
                  <input
                    type="number"
                    min="0"
                    disabled={!canEdit}
                    className="num-input"
                    value={hitDice.current}
                    onChange={(e) =>
                      updateData((d) => ({
                        ...d,
                        hitDice: { ...hitDice, current: Math.max(0, Math.floor(Number(e.target.value) || 0)) },
                      }))
                    }
                  />
                </label>
                <label className="mini-field">
                  <span>Макс. к.х.</span>
                  <input
                    type="number"
                    min="1"
                    disabled={!canEdit}
                    className="num-input"
                    value={hitDice.max}
                    onChange={(e) =>
                      updateData((d) => ({
                        ...d,
                        hitDice: { ...hitDice, max: Math.max(1, Math.floor(Number(e.target.value) || 1)) },
                      }))
                    }
                  />
                </label>
              </div>
            </div>

            {/* 6 характеристик + спасброски */}
            <div className="abilities-grid">
              {ABILITIES.map((ab) => {
                const score = draft.data.abilities[ab.key];
                const mod = getAbilityMod(score);
                const saveProf = Boolean(draft.data.savingThrows?.[ab.key]);
                const saveBonus = getSaveBonus(draft.data, ab.key);
                return (
                  <div key={ab.key} className="ability-box">
                    <span className="muted">{ab.short}</span>
                    <input
                      type="number"
                      min="1"
                      max="30"
                      disabled={!canEdit}
                      className="num-input"
                      style={{ textAlign: "center", width: "54px" }}
                      value={score}
                      onChange={(e) =>
                        updateData((d) => ({
                          ...d,
                          abilities: {
                            ...d.abilities,
                            [ab.key]: Math.min(30, Math.max(1, Math.floor(Number(e.target.value) || 1))),
                          },
                        }))
                      }
                    />
                    <button
                      type="button"
                      className="chip"
                      onClick={() =>
                        void quickRoll(`1d20${formatMod(mod)}`, `Проверка ${ab.label}`)
                      }
                    >
                      {formatMod(mod)}
                    </button>
                    <div className="row" style={{ gap: "4px", justifyContent: "center" }}>
                      <input
                        type="checkbox"
                        disabled={!canEdit}
                        checked={saveProf}
                        title="Владение спасброском"
                        onChange={(e) =>
                          updateData((d) => ({
                            ...d,
                            savingThrows: { ...d.savingThrows, [ab.key]: e.target.checked },
                          }))
                        }
                      />
                      <button
                        type="button"
                        className="skill-roll"
                        onClick={() =>
                          void quickRoll(`1d20${formatMod(saveBonus)}`, `Спасбросок ${ab.label}`)
                        }
                      >
                        Спас {formatMod(saveBonus)}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Навыки (18) */}
            <div className="sheet-subbox form">
              <strong>Навыки</strong>
              <span className="muted">Клик по кружку: — (нет) → ● (владение) → ★ (компетентность)</span>
              <div className="skills-grid">
                {SKILLS.map((skill) => {
                  const rank = draft.data.skills?.[skill.key] ?? 0;
                  const bonus = getSkillBonus(draft.data, skill.key);
                  return (
                    <div key={skill.key} className="skill-row">
                      <button
                        type="button"
                        className="prof-dot"
                        disabled={!canEdit}
                        onClick={() => cycleSkillProf(skill.key)}
                        title="Переключить владение"
                      >
                        {rank === 2 ? "★" : rank === 1 ? "●" : "○"}
                      </button>
                      <span className="skill-name">{skill.label}</span>
                      <button
                        type="button"
                        className="chip"
                        onClick={() =>
                          void quickRoll(`1d20${formatMod(bonus)}`, skill.label)
                        }
                      >
                        {formatMod(bonus)}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
            
            <select
              className="select-input"
              value={attackMode}
              onChange={(e) =>
                setAttackMode(e.target.value as "normal" | "adv" | "dis")
              }
              title="Режим броска попадания"
            >
              <option value="normal">Обычн. (1d20)</option>
              <option value="adv">Преим. (2d20kh1)</option>
              <option value="dis">Помеха (2d20kl1)</option>
            </select>

            <div className="muted" style={{ fontSize: "12px" }}>
              {targetCombatant ? (
                <>
                  Цель: <strong>{targetCombatant.name}</strong>
                  {targetCombatant.ac !== null ? ` (AC ${targetCombatant.ac})` : ""}
                </>
              ) : (
                "Цель не выбрана — кликни токен на карте или нажми «Цель» в трекере боя."
              )}
            </div>

            {/* Атаки с клик-броском попадания и урона */}
            <div className="sheet-subbox form">
              <div className="row">
                <strong>Атаки и кантрипы</strong>
                <span className="spacer" />
                {canEdit && (
                  <button type="button" className="chip" onClick={addAttack}>
                    + Атака
                  </button>
                )}
              </div>
              {(draft.data.attacks ?? []).map((atk) => {
                const { hitBonus, attackExpr, dmgExpr, critExpr } = weaponRolls(draft.data, atk, attackMode);
                return (
                  <div key={atk.id} className="row attack-row">
                    <input
                      type="text"
                      disabled={!canEdit}
                      value={atk.name}
                      onChange={(e) =>
                        updateData((d) => ({
                          ...d,
                          attacks: (d.attacks ?? []).map((a) =>
                            a.id === atk.id ? { ...a, name: e.target.value } : a
                          ),
                        }))
                      }
                      style={{ width: "140px" }}
                    />
                    <select
                      className="select-input"
                      disabled={!canEdit}
                      value={atk.ability}
                      onChange={(e) =>
                        updateData((d) => ({
                          ...d,
                          attacks: (d.attacks ?? []).map((a) =>
                            a.id === atk.id ? { ...a, ability: e.target.value as AbilityKey } : a
                          ),
                        }))
                      }
                    >
                      {ABILITIES.map((ab) => (
                        <option key={ab.key} value={ab.key}>{ab.short}</option>
                      ))}
                    </select>
                    <label className="row muted">
                      <input
                        type="checkbox"
                        disabled={!canEdit}
                        checked={atk.proficient}
                        onChange={(e) =>
                          updateData((d) => ({
                            ...d,
                            attacks: (d.attacks ?? []).map((a) =>
                              a.id === atk.id ? { ...a, proficient: e.target.checked } : a
                            ),
                          }))
                        }
                      />
                      БМ
                    </label>
                    
                    <label className="row muted" title="Плоский/магический бонус к попаданию (+1, +2, +3)">
                      +
                      <input
                        type="number"
                        min="-10"
                        max="20"
                        disabled={!canEdit}
                        className="num-input"
                        style={{ width: "48px" }}
                        value={atk.bonusFlat}
                        onChange={(e) =>
                          updateData((d) => ({
                            ...d,
                            attacks: (d.attacks ?? []).map((a) =>
                              a.id === atk.id
                                ? {
                                    ...a,
                                    bonusFlat: Math.min(
                                      20,
                                      Math.max(-10, Math.floor(Number(e.target.value) || 0))
                                    ),
                                  }
                                : a
                            ),
                          }))
                        }
                      />
                    </label>

                    <input
                      type="text"
                      disabled={!canEdit}
                      value={atk.damageDice}
                      placeholder="1d8"
                      onChange={(e) =>
                        updateData((d) => ({
                          ...d,
                          attacks: (d.attacks ?? []).map((a) =>
                            a.id === atk.id ? { ...a, damageDice: e.target.value } : a
                          ),
                        }))
                      }
                      style={{ width: "68px" }}
                    />
                    <button
                        type="button"
                        className="chip chip--primary"
                        onClick={() =>
                          void quickRoll(attackExpr, `${atk.name} (попадание)`, {
                            rollKind: "attack",
                            targetCombatantId: targetCombatant?.id ?? null,
                          })
                        }
                      >
                        Атака {formatMod(hitBonus)}
                      </button>
                      <button
                        type="button"
                        className="chip chip--danger"
                        onClick={() =>
                          void quickRoll(
                            dmgExpr,
                            `${atk.name} (урон${atk.damageType ? `: ${atk.damageType}` : ""})`,
                            {
                              rollKind: "damage",
                              targetCombatantId: targetCombatant?.id ?? null,
                              damageType: atk.damageType || undefined,
                            }
                          )
                        }
                      >
                        Урон {dmgExpr}
                      </button>
                      <button
                        type="button"
                        className="chip chip--danger"
                        title={`Критический урон: ${critExpr}`}
                        onClick={() =>
                          void quickRoll(
                            critExpr,
                            `${atk.name} (крит-урон${atk.damageType ? `: ${atk.damageType}` : ""})`,
                            {
                              rollKind: "damage",
                              targetCombatantId: targetCombatant?.id ?? null,
                              damageType: atk.damageType || undefined,
                            }
                          )
                        }
                      >
                        Крит
                    </button>

                    {canEdit && (
                      <button
                        type="button"
                        className="chip chip--danger"
                        onClick={() =>
                          updateData((d) => ({
                            ...d,
                            attacks: (d.attacks ?? []).filter((a) => a.id !== atk.id),
                          }))
                        }
                      >
                        ×
                      </button>
                    )}
                  </div>
                );
              })}
            </div>

            </>}
            {/* Заклинания, обычные ячейки и магия договора */}
            <div className="sheet-subbox form">
              <div className="row">
                <strong>Заклинания и ячейки</strong>
                <label className="row muted">
                  Базовая хар-ка:
                  <select
                    className="select-input"
                    disabled={!canEdit}
                    value={draft.data.spellcastingAbility ?? ""}
                    onChange={(e) =>
                      updateData((d) => ({
                        ...d,
                        spellcastingAbility: (e.target.value || null) as AbilityKey | null,
                      }))
                    }
                  >
                    <option value="">Нет</option>
                    {ABILITIES.map((ab) => (
                      <option key={ab.key} value={ab.key}>{ab.label}</option>
                    ))}
                  </select>
                </label>
                {spellDc !== null && <span className="badge">СЛ {spellDc}</span>}
                {spellAtk !== null && <span className="badge">Атака {formatMod(spellAtk)}</span>}
              </div>

              <details key={String(bookOpen)} className="spell-settings" open={!bookOpen || undefined}>
              <summary>Ячейки и магия договора</summary>
              <div className="slots-grid">
                {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((lvl) => {
                  const pool = draft.data.spellSlots?.[lvl] ?? { current: 0, max: 0 };
                  return (
                    <div key={lvl} className="slot-box">
                      <span className="muted">{lvl} кр.</span>
                      <div className="row" style={{ gap: "4px", flexWrap: "nowrap" }}>
                        <input
                          type="number"
                          min="0"
                          max="20"
                          disabled={!canEdit}
                          className="num-input"
                          style={{ width: "44px" }}
                          aria-label={`Доступно ячеек круга ${lvl}`}
                          value={pool.current}
                          onChange={(e) => updateSlotPool(lvl, "current", Number(e.target.value))}
                        />
                        <span>/</span>
                        <input
                          type="number"
                          min="0"
                          max="20"
                          disabled={!canEdit}
                          className="num-input"
                          style={{ width: "44px" }}
                          aria-label={`Максимум ячеек круга ${lvl}`}
                          value={pool.max}
                          onChange={(e) => updateSlotPool(lvl, "max", Number(e.target.value))}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Отдельно: Магия договора (Колдун) */}
              <div className="row">
                <label className="row muted">
                  <input
                    type="checkbox"
                    disabled={!canEdit}
                    checked={Boolean(draft.data.pactSlots)}
                    onChange={(e) =>
                      updateData((d) => ({
                        ...d,
                        pactSlots: e.target.checked
                          ? { level: 1, current: 1, max: 1 }
                          : undefined,
                      }))
                    }
                  />
                  Магия договора (колдун)
                </label>
                {draft.data.pactSlots && (
                  <>
                    <label className="row muted">
                      Круг
                      <input
                        type="number"
                        min="1"
                        max="9"
                        disabled={!canEdit}
                        className="num-input"
                        style={{ width: "48px" }}
                        value={draft.data.pactSlots.level}
                        onChange={(e) =>
                          updateData((d) => ({
                            ...d,
                            pactSlots: {
                              ...d.pactSlots!,
                              level: Math.min(9, Math.max(1, Math.floor(Number(e.target.value) || 1))),
                            },
                          }))
                        }
                      />
                    </label>
                    <label className="row muted">
                      Ячейки
                      <input
                        type="number"
                        min="0"
                        max="10"
                        disabled={!canEdit}
                        className="num-input"
                        style={{ width: "48px" }}
                        value={draft.data.pactSlots.current}
                        onChange={(e) =>
                          updateData((d) => ({
                            ...d,
                            pactSlots: {
                              ...d.pactSlots!,
                              current: Math.max(0, Math.floor(Number(e.target.value) || 0)),
                            },
                          }))
                        }
                      />
                      /
                      <input
                        type="number"
                        min="0"
                        max="10"
                        disabled={!canEdit}
                        className="num-input"
                        style={{ width: "48px" }}
                        value={draft.data.pactSlots.max}
                        onChange={(e) =>
                          updateData((d) => ({
                            ...d,
                            pactSlots: {
                              ...d.pactSlots!,
                              max: Math.max(0, Math.floor(Number(e.target.value) || 0)),
                            },
                          }))
                        }
                      />
                    </label>
                  </>
                )}
              </div>
              </details>
            </div>
            {bookOpen ? <SpellBook key={draft.id ?? "new"} actorId={draft.id}
              socket={socket} data={draft.data} canEdit={canEdit} dirty={dirty} busy={busy || !connected}
              onArea={onArea} save={() => void handleSave()} target={targetCombatant} targets={combatants} select={selectTarget}
              update={spells => updateData(d => ({ ...d, spells }))} /> : <>
            {/* Инвентарь, валюта и заметки */}
            <div className="sheet-subbox form">
              <div className="row">
                <strong>Инвентарь и валюта</strong>
                <span className="spacer" />
                {canEdit && (
                  <button type="button" className="chip" onClick={addItem}>
                    + Предмет
                  </button>
                )}
              </div>

              <div className="row">
                {(["cp", "sp", "gp", "pp"] as const).map((coin) => (
                  <label key={coin} className="row muted">
                    {coin === "cp" ? "ММ" : coin === "sp" ? "СМ" : coin === "gp" ? "ЗМ" : "ПМ"}
                    <input
                      type="number"
                      min="0"
                      disabled={!canEdit}
                      className="num-input"
                      style={{ width: "68px" }}
                      value={currency[coin]}
                      onChange={(e) =>
                        updateData((d) => ({
                          ...d,
                          currency: {
                            ...currency,
                            [coin]: Math.max(0, Math.floor(Number(e.target.value) || 0)),
                          },
                        }))
                      }
                    />
                  </label>
                ))}
              </div>

              {(draft.data.inventory ?? []).map((item) => (
                <div key={item.id} className="row">
                  <input
                    type="text"
                    disabled={!canEdit}
                    value={item.name}
                    style={{ flex: 1, minWidth: "140px" }}
                    onChange={(e) =>
                      updateData((d) => ({
                        ...d,
                        inventory: (d.inventory ?? []).map((it) =>
                          it.id === item.id ? { ...it, name: e.target.value } : it
                        ),
                      }))
                    }
                  />
                  <label className="row muted">
                    ×
                    <input
                      type="number"
                      min="0"
                      disabled={!canEdit}
                      className="num-input"
                      style={{ width: "60px" }}
                      value={item.qty}
                      onChange={(e) =>
                        updateData((d) => ({
                          ...d,
                          inventory: (d.inventory ?? []).map((it) =>
                            it.id === item.id
                              ? { ...it, qty: Math.max(0, Math.floor(Number(e.target.value) || 0)) }
                              : it
                          ),
                        }))
                      }
                    />
                  </label>
                  {canEdit && (
                    <button
                      type="button"
                      className="chip chip--danger"
                      onClick={() =>
                        updateData((d) => ({
                          ...d,
                          inventory: (d.inventory ?? []).filter((it) => it.id !== item.id),
                        }))
                      }
                    >
                      ×
                    </button>
                  )}
                </div>
              ))}

              <label className="mini-field">
                <span>Заметки, заклинания, особенности</span>
                <textarea
                  className="notes-area"
                  disabled={!canEdit}
                  rows={4}
                  value={draft.data.notes ?? ""}
                  onChange={(e) =>
                    updateData((d) => ({ ...d, notes: e.target.value }))
                  }
                />
              </label>
            </div>
            </>}
          </div>
        )}
      </section>
    </div>
  );
}
