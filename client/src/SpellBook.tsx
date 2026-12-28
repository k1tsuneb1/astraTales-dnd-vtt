import { describeArea, shapes, type StartAim } from "./AreaAim";
import type { TemplateConfig, TemplateShape } from "../../src/types/map";
import { useEffect, useState } from "react";
import type { Socket } from "socket.io-client";
import { ABILITIES, getSpellSaveDc, type AbilityKey, type ActorData, type Spell } from "../../src/types/dnd";
import type { CombatantView } from "../../src/types/combat";
import type { ClientToServerEvents, CombatLogEntry, ServerToClientEvents } from "../../src/types/events";
import "./spells.css";

const kinds = { save: "Спасбросок", attack: "Атака", damage: "Урон", heal: "Лечение", utility: "Эффект" };
const ranks = Array.from({ length: 10 }, (_, n) => n);
const rank = (level: number) => level ? level + " кр." : "Заговор";
const blank: Omit<Spell, "id"> = {
  name: "Новое заклинание", kind: "save", level: 0, ability: "dex",
  dice: "1d8", extraDice: "", addModifier: false, onSave: "none", notes: "",
};
const examples: Omit<Spell, "id">[] = [
  { ...blank, name: "Искра рассвета", extraDice: "1d8" },
  { ...blank, name: "Ледяная игла", kind: "attack", extraDice: "1d8" },
  { ...blank, name: "Звон тишины", ability: "wis", level: 1, dice: "2d6", extraDice: "1d6", onSave: "half" },
  { ...blank, name: "Живой источник", level: 1, kind: "heal", addModifier: true, extraDice: "1d8" },
  { ...blank, name: "Вспышка солнца", area: { shape: "circle", sizeFt: 20, lineWidthFt: 5 }, level: 3, dice: "8d6", extraDice: "1d6", onSave: "half" },
];

export function SpellResult({ entry }: { entry: CombatLogEntry }) {
  const { spell, result } = entry.payload;
  if (!spell) return null;
  return <div className="spell-result">
    {spell.outcome && <strong>{spell.outcome}</strong>}
    {spell.check && <span>{spell.check.expression} → {spell.check.total}</span>}
    {result && <span>{spell.heal ? "Лечение" : "Урон"} · {spell.amount}</span>}
  </div>;
}

function Editor({ spell, change, remove }: {
  spell: Spell; change: (patch: Partial<Spell>) => void; remove: () => void;
}) {
  const effect = spell.kind === "utility";
  const config = spell.area;
  const setArea = (patch: Partial<TemplateConfig>) => change({
    area: { shape: "circle", sizeFt: 20, lineWidthFt: 5, ...config, ...patch },
  });
  return <div className="spell-editor">
    <label className="mini-field spell-wide">Название
      <input type="text" maxLength={80} value={spell.name} onChange={e => change({ name: e.target.value })} />
    </label>
    <label className="mini-field">Круг
      <select className="select-input" value={spell.level} onChange={e => change({ level: Number(e.target.value) })}>
        {ranks.map(n => <option key={n} value={n}>{rank(n)}</option>)}
      </select>
    </label>
    <label className="mini-field">Действие
      <select className="select-input" value={spell.kind}
        onChange={e => change({ kind: e.target.value as Spell["kind"],
          area: ["attack", "utility"].includes(e.target.value) ? undefined : config })}>
        {Object.entries(kinds).map(([v, name]) => <option key={v} value={v}>{name}</option>)}
      </select>
    </label>
    {!effect && spell.kind !== "attack" && <>
      <label className="mini-field">Область на карте
        <select className="select-input" value={config?.shape ?? ""}
          onChange={e => e.target.value ? setArea({ shape: e.target.value as TemplateShape }) : change({ area: undefined })}>
          <option value="">Выбирать при применении</option>
          {Object.entries(shapes).map(([v, name]) => <option key={v} value={v}>{name}</option>)}
        </select>
      </label>
      {config && <label className="mini-field">
        {config.shape === "circle" ? "Радиус" : config.shape === "cube" ? "Сторона" : "Длина"}
        <select className="select-input" value={config.sizeFt} onChange={e => setArea({ sizeFt: Number(e.target.value) })}>
          {Array.from({ length: 24 }, (_, i) => <option key={i} value={(i + 1) * 5}>{(i + 1) * 5} фт</option>)}
        </select>
      </label>}
      {config?.shape === "line" && <label className="mini-field">Ширина
        <select className="select-input" value={config.lineWidthFt} onChange={e => setArea({ lineWidthFt: Number(e.target.value) })}>
          {[5, 10, 15, 20, 25, 30].map(n => <option key={n} value={n}>{n} фт</option>)}
        </select>
      </label>}
    </>}
    {spell.kind === "save" && <>
      <label className="mini-field">Спасбросок цели
        <select className="select-input" value={spell.ability}
          onChange={e => change({ ability: e.target.value as AbilityKey })}>
          {ABILITIES.map(a => <option key={a.key} value={a.key}>{a.label}</option>)}
        </select>
      </label>
      <label className="mini-field">При успехе
        <select className="select-input" value={spell.onSave}
          onChange={e => change({ onSave: e.target.value as Spell["onSave"] })}>
          <option value="none">Без урона</option><option value="half">Половина урона</option>
        </select>
      </label>
    </>}
    {!effect && <>
      <label className="mini-field">{spell.kind === "heal" ? "Лечение" : "Урон"}
        <input type="text" placeholder={spell.kind === "save" ? "Без урона" : "2d6+3"} maxLength={40}
          value={spell.dice} onChange={e => change({ dice: e.target.value })} />
      </label>
      <label className="mini-field">{spell.level ? "За каждый круг выше" : "На уровнях 5, 11, 17"}
        <input type="text" placeholder="Например, 1d6" maxLength={40} value={spell.extraDice}
          onChange={e => change({ extraDice: e.target.value })} />
      </label>
      <label className="row spell-wide muted"><input type="checkbox" checked={spell.addModifier}
        onChange={e => change({ addModifier: e.target.checked })} />Прибавить модификатор заклинателя</label>
    </>}
    <label className="mini-field spell-wide">{effect ? "Описание для чата" : "Заметки"}
      <textarea className="notes-area" rows={2} maxLength={600} value={spell.notes}
        onChange={e => change({ notes: e.target.value })} />
    </label>
    <button className="chip chip--danger" onClick={remove}>Убрать из книги</button>
  </div>;
}

type BookProps = {
  onArea?: StartAim;
  actorId?: string; data: ActorData; canEdit: boolean; dirty: boolean; busy: boolean;
  socket: Socket<ServerToClientEvents, ClientToServerEvents> | null;
  select: (id: string | null) => void;
  target: CombatantView | null; targets: CombatantView[];
} & ({
  compact: true; save?: never; update?: never;
} | {
  compact?: false; save: () => void; update: (list: Spell[]) => void;
});

export function SpellBook({ compact, onArea, actorId, data, canEdit, dirty, busy, socket, target, targets, select, update, save }: BookProps) {
  const spells = data.spells ?? [];
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState("");
  const [slot, setSlot] = useState<Record<string, string>>({});
  const [casting, setCasting] = useState(false);
  const [lastSpell, setLastSpell] = useState("");
  const [result, setResult] = useState<CombatLogEntry | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!dirty) setEditing("");
  }, [dirty]);

  const dc = getSpellSaveDc(data);
  const available = ranks.flatMap(level => {
    const pool = data.spellSlots?.[level];
    return level && pool?.current ? [{ level, value: String(level), label: rank(level) + " · " + pool.current + "/" + pool.max }] : [];
  });
  const pact = data.pactSlots;
  if (pact?.current) available.push({ level: pact.level, value: "pact",
    label: "Договор " + rank(pact.level) + " · " + pact.current + "/" + pact.max });
  function add(preset: Omit<Spell, "id">, edit: boolean) {
    const id = crypto.randomUUID?.() ?? String(Date.now());
    update?.([{ ...preset, id }, ...spells]);
    setQuery("");
    setEditing(edit ? id : "");
  }

  async function cast(spell: Spell, level: number, pact: boolean) {
    if (!socket?.connected || casting || dirty || !actorId) return;
    setCasting(true);
    setLastSpell(spell.id);
    setResult(null);
    setError("");
    try {
      const ack = await socket.timeout(7000).emitWithAck("spell:cast", {
        actorId, spellId: spell.id, level, pact, targetId: target?.id ?? null,
      });
      if (ack.ok) setResult(ack.entry);
      else setError(ack.error);
    } catch {
      setError("Нет подтверждения. Проверь журнал перед повторным применением.");
    } finally { setCasting(false); }
  }

  const [picked, setPicked] = useState("");
  const favorites = spells.filter(s => s.favorite);
  const current = spells.find(s => s.id === picked) ?? favorites[0] ?? spells[0];
  const visible = compact ? (current ? [current] : []) : spells.filter(s => s.id === editing || s.name.toLowerCase().includes(query.trim().toLowerCase()));
  return <div className="spell-book">
    {compact ? <>
      {spells.length > 0 && <div className="row">
        <select className="select-input" aria-label="Быстрый выбор заклинания" value={current.id}
          onChange={e => setPicked(e.target.value)}>
          {spells.map(s => <option key={s.id} value={s.id}>{s.favorite ? "★ " : ""}{s.name} · {rank(s.level)}</option>)}
        </select>
        <span className="muted">{available.length ? available.map(p => p.label).join("  ·  ") : "Нет доступных ячеек"}</span>
      </div>}
      {favorites.length > 0 && <div className="quick-favorites">
        {favorites.map(s => <button key={s.id} className="chip" aria-pressed={current.id === s.id}
          onClick={() => setPicked(s.id)}>★ {s.name}</button>)}
      </div>}
    </> : <>
    <div className="row">
      <input type="search" className="select-input" placeholder="Найти заклинание" aria-label="Поиск по книге"
        value={query} onChange={e => { setEditing(""); setQuery(e.target.value); }} />
      {canEdit && <button className="chip chip--primary" disabled={spells.length >= 150}
        onClick={() => add(blank, true)}>+ Своё заклинание</button>}
    </div>
    {canEdit && <details className="spell-examples" open={!spells.length || undefined}>
      <summary>Добавить готовый пример</summary>
      <div className="row">{examples.map(s => <button key={s.name} className="chip"
        disabled={spells.length >= 150 || spells.some(known => known.name === s.name)}
        onClick={() => add(s, false)}>+ {s.name} · {rank(s.level)}</button>)}</div>
    </details>}
    {canEdit && <label className="row muted">Цель в бою
      <select className="select-input" value={target?.id ?? ""} onChange={e => select(e.target.value || null)}>
        <option value="">Без цели</option>
        {targets.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
      </select>
    </label>}
    {canEdit && !targets.length && <p className="muted">Для одной цели добавь её в бой из листа. Для области достаточно токенов с листами.</p>}
    </>}
    {dirty && <p className="spell-hint">Нажми «Сохранить» в шапке листа перед применением.</p>}

    {!visible.length && <p className="muted">{spells.length ? "Совпадений нет" : "В книге пока нет заклинаний."}</p>}
    {visible.map(spell => {
      const choices = spell.level ? available.filter(p => p.level >= spell.level) : [];
      const chosen = choices.find(p => p.value === (slot[spell.id] || String(spell.level)));
      const needsTarget = spell.kind === "save" || spell.kind === "attack";
      const requiresAbility = needsTarget || (spell.kind !== "utility" && spell.addModifier);
      const canAim = ["save", "damage", "heal"].includes(spell.kind);
      const resourceError = requiresAbility && dc === null ? "Выбери базовую характеристику"
        : spell.level && !choices.length ? "Нет доступных ячеек"
        : spell.level && !chosen ? "Выбери ячейку"
        : "";
      const reason = resourceError || (needsTarget && !target ? (canAim && onArea ? "Выбери цель или область" : "Выбери цель в бою")
        : spell.kind === "save" && !target?.actorId ? "Для спасброска нужен лист цели" : "");
      const edit = !compact && canEdit && editing === spell.id;
      return <article className="spell-card" key={spell.id}>
        <div className="row">
          <span className="spell-rank">{rank(spell.level)}</span>
          <strong>{spell.name}</strong><span className="spacer" />
          {canEdit && !compact && <button className="chip spell-star" aria-pressed={!!spell.favorite}
            title="Избранное на панели токена" aria-label={"В избранное · " + spell.name}
            onClick={() => update(spells.map(s => s.id === spell.id ? { ...s, favorite: !s.favorite } : s))}>
            {spell.favorite ? "★" : "☆"}</button>}
          {canEdit && !compact && <button className="chip" onClick={() => setEditing(edit ? "" : spell.id)}>
            {edit ? "Свернуть" : "Изменить"}</button>}
        </div>
        {edit ? <Editor spell={spell}
          change={patch => update(spells.map(s => s.id === spell.id ? { ...s, ...patch } : s))}
          remove={() => { update(spells.filter(s => s.id !== spell.id)); setEditing(""); }} />
        : <>
          <div className="muted">{kinds[spell.kind]}
            {spell.kind === "save" && " " + ABILITIES.find(a => a.key === spell.ability)?.short +
              " · СЛ " + (dc ?? "—") + (spell.dice && spell.onSave === "half" ? " · половина при успехе" : "")}
            {spell.kind !== "utility" && spell.dice && " · " + spell.dice + (spell.addModifier ? " + мод." : "")}
            {spell.kind !== "utility" && spell.extraDice && " · " + (/^[+-]/.test(spell.extraDice) ? "" : "+") + spell.extraDice + (spell.level ? "/круг" : " на ур. 5, 11, 17")}
          </div>
          {spell.area && <div className="muted">{describeArea(spell.area)}</div>}
          {spell.notes && <div className="spell-note">{spell.notes}</div>}
          {canEdit && <div className="row">
            {choices.length > 0 && <select className="select-input" aria-label={"Ячейка для " + spell.name} value={chosen?.value ?? ""}
              onChange={e => setSlot({ ...slot, [spell.id]: e.target.value })}>
              {!chosen && <option value="" disabled>Выбери ячейку</option>}
              {choices.map(p => <option key={p.value} value={p.value}>{p.label}</option>)}
            </select>}
            <button disabled={busy || dirty || casting || !socket?.connected || !!reason}
              onClick={() => void cast(spell, chosen?.level ?? 0, chosen?.value === "pact")}>Применить</button>
            {canAim && <button className="chip chip--primary"
              disabled={busy || dirty || casting || !socket?.connected || !!resourceError || !onArea || !actorId}
              onClick={() => actorId && onArea?.({ actorId, spellId: spell.id, level: chosen?.level ?? 0,
                pact: chosen?.value === "pact" }, spell)}>На карту</button>}
            {reason && <span className="spell-hint">{reason}</span>}
            {canAim && !onArea && <span className="muted">Для области нужна активная сцена</span>}
          </div>}
        </>}
        {canEdit && dirty && edit && <button onClick={save} disabled={busy}>Сохранить лист</button>}
        {lastSpell === spell.id && error && <p role="alert" className="error">{error}</p>}
        {lastSpell === spell.id && result && <div role="status" className="spell-receipt">
          {result.payload.label}<SpellResult entry={result} />
          {result.payload.autoApplied && <span className="status-ok">Авто · применено</span>}
        </div>}
      </article>;
    })}
  </div>;
}
