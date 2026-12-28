import { actionBarBounds } from "../../src/engine/viewport";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ABILITIES, SKILLS, formatMod, getAbilityMod, getSaveBonus, getSkillBonus, type ActorView } from "../../src/types/dnd";
import { d20Expression, weaponRolls, type RollMode } from "../../src/engine/attack";
import type { CombatantView, CombatStateView, SimpleAck } from "../../src/types/combat";
import type { RollCreateMeta } from "../../src/types/events";
import type { TokenView } from "../../src/types/map";
import type { SheetProps } from "./CharacterSheet";
import { CONDITION_PRESETS } from "./CombatTracker";
import { SpellBook } from "./SpellBook";
import "./tokenActions.css";

export type MenuPoint = { tokenId: string; x: number; y: number };
type Props = SheetProps & {
  combat: CombatStateView | null;
  selected: TokenView | null;
  menu: MenuPoint | null;
  menuToken?: TokenView;
  setMenu: (point: MenuPoint | null) => void;
  selectToken: (id: string | null) => void;
  openActor: (id: string, book: boolean) => void;
};
type Details = {
  token: TokenView;
  actor?: ActorView;
  unit?: CombatantView;
  gm: boolean;
  canAct: boolean;
};

export function TokenActions(props: Props) {
  function details(token: TokenView): Details {
    const unit = props.combatants.find(c => c.id === token.combatantId);
    const actor = props.actors.find(a => a.id === (token.actorId ?? unit?.actorId));
    const gm = props.currentUser.role === "gm";
    return { token, unit, actor, gm, canAct: gm || actor?.ownerId === props.currentUser.id };
  }
  return <>
    {props.selected && <QuickBar key={props.selected.id} {...props} {...details(props.selected)} />}
    {props.menu && props.menuToken &&
      <TokenMenu key={props.menuToken.id} {...props} {...details(props.menuToken)} point={props.menu} />}
  </>;
}

function Summary({ token, actor, unit, canAct }: Details) {
  const hp = unit ?? token;
  return <>
    <div className="token-title">
      <strong>{token.name}{token.isHidden && " · скрыт"}</strong>
      <small>{actor ? "Владелец · " + (actor.ownerName ?? "не назначен") : "Нет доступного листа"}</small>
    </div>
    {!canAct && <span className="badge">Только просмотр</span>}
    {hp.hpCurrent !== null && hp.hpMax !== null && <div className="token-hp">
      HP {hp.hpCurrent}/{hp.hpMax}{!!hp.hpTemp && " +" + hp.hpTemp}
      <progress value={hp.hpCurrent} max={Math.max(1, hp.hpMax)} />
    </div>}
    {hp.conditions.map(c => <span className="badge" key={c}>{c}{unit?.durations[c] && " · " + unit.durations[c]}</span>)}
  </>;
}

function useCommand({ socket, connected }: Props) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const disabled = pending || !connected;
  async function run(send: (s: NonNullable<Props["socket"]>) => Promise<SimpleAck>, done?: () => void) {
    if (disabled || !socket?.connected) return;
    setError("");
    setPending(true);
    try {
      const ack = await send(socket);
      if (!ack.ok) setError(ack.error);
      else done?.();
    } catch {
      setError("Нет подтверждения. Проверь результат перед повтором.");
    } finally { setPending(false); }
  }
  return { run, disabled, error };
}

function TokenMenu(props: Props & Details & { point: MenuPoint }) {
  const { token, actor, unit, gm, point, setMenu, openActor, targetCombatant, selectTarget } = props;
  const { run, error, disabled } = useCommand(props);
  const ref = useRef<HTMLDivElement>(null);
  const [amount, setAmount] = useState("1");
  const [condition, setCondition] = useState("");
  const [rounds, setRounds] = useState("");
  const tokenId = token.id;
  useLayoutEffect(() => {
    const menu = ref.current!;
    const place = () => {
      menu.style.left = Math.max(8, Math.min(point.x, innerWidth - menu.offsetWidth - 8)) + "px";
      menu.style.top = Math.max(8, Math.min(point.y, innerHeight - menu.offsetHeight - 8)) + "px";
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(menu);
    return () => observer.disconnect();
  }, [point]);
  const close = () => setMenu(null);
  const targeted = unit && unit.id === targetCombatant?.id;
  useEffect(() => {
    const outside = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setMenu(null); };
    const escape = (e: KeyboardEvent) => { if (e.key === "Escape") setMenu(null); };
    const resize = () => setMenu(null);
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("keydown", escape);
    window.addEventListener("resize", resize);
    return () => {
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("keydown", escape);
      window.removeEventListener("resize", resize);
    };
  }, [setMenu]);
  function toggle(name: string) {
    if (!unit) return;
    void run(s => s.timeout(5000).emitWithAck("combat:toggleCondition", {
      combatantId: unit.id, condition: name, rounds: rounds ? Number(rounds) : undefined,
    }), () => { setCondition(""); setRounds(""); });
  }
  return <div ref={ref} className="token-menu" role="dialog" aria-label={"Действия · " + token.name}
    onContextMenu={e => e.preventDefault()}>
    <div className="row"><Summary {...props} /><button className="chip token-x" aria-label="Закрыть меню" onClick={close}>×</button></div>
    <div className="row">
      <button className="chip" onClick={() => { props.selectToken(tokenId); close(); }}>Выбрать</button>
      {unit && <button className="chip chip--primary" onClick={() => {
        selectTarget(targeted ? null : unit.id); close();
      }}>{targeted ? "Снять цель" : "Сделать целью"}</button>}
      {actor && <>
        <button className="chip" onClick={() => openActor(actor.id, false)}>Лист</button>
        <button className="chip" onClick={() => openActor(actor.id, true)}>Книга заклинаний</button>
      </>}
    </div>
    {!unit && <small>Для выбора целью, состояний и изменения HP мастер может добавить токен в бой.</small>}
    {gm && <fieldset disabled={disabled}>
      {unit ? <>
        <div className="row">
          <input type="number" aria-label="Количество HP" min="1" max="9999" value={amount} onChange={e => setAmount(e.target.value)} />
          {([["damage", "Урон"], ["heal", "Лечение"], ["temp", "Врем. HP"]] as const).map(([kind, label]) =>
            <button key={kind} className={"chip chip--" + (kind === "damage" ? "danger" : "heal")}
              disabled={!Number.isInteger(+amount) || +amount < 1 || +amount > 9999}
              onClick={() => void run(s => s.timeout(5000).emitWithAck("combat:hp", {
                combatantId: unit.id, action: { kind, amount: +amount },
              }))}>{label}</button>)}
        </div>
        <div className="row">
          <input type="text" list="token-presets" placeholder="Состояние" aria-label="Состояние" maxLength={40}
            value={condition} onChange={e => setCondition(e.target.value)} />
          <datalist id="token-presets">{CONDITION_PRESETS.map(c => <option key={c} value={c} />)}</datalist>
          <input type="number" placeholder="Раунды" aria-label="Сколько раундов" min="1" max="100"
            value={rounds} onChange={e => setRounds(e.target.value)} />
          <button className="chip" disabled={!condition.trim() || (!!rounds && (!Number.isInteger(+rounds) || +rounds < 1 || +rounds > 100))}
            onClick={() => toggle(condition.trim())}>{unit.conditions.includes(condition.trim()) ? "Снять" : "Наложить"}</button>
        </div>
        {!!unit.conditions.length && <div className="row">{unit.conditions.map(c =>
          <button className="chip" key={c} onClick={() => toggle(c)}>Снять · {c}</button>)}</div>}
      </> : <button className="chip chip--primary" onClick={() => void run(s => s.timeout(5000).emitWithAck(
        "token:toCombat", { tokenId, initiativeMode: "roll" }))}>Добавить в бой</button>}
      <div className="row">
        <button className="chip" onClick={() => void run(s => s.timeout(5000).emitWithAck(
          "token:update", { tokenId, isHidden: !token.isHidden }), close)}>{token.isHidden ? "Показать" : "Скрыть"}</button>
        <button className="chip" title="Копия с тем же листом, без участия в бою"
          onClick={() => void run(s => s.timeout(5000).emitWithAck("token:duplicate", { tokenId }), close)}>Дублировать</button>
        <button className="chip chip--danger" onClick={() => {
          if (window.confirm("Удалить токен «" + token.name + "» со сцены? Лист сохранится.")) {
            void run(s => s.timeout(5000).emitWithAck("token:delete", { tokenId }), close);
          }
        }}>Удалить</button>
      </div>
    </fieldset>}
    {error && <span role="alert" className="error">{error}</span>}
  </div>;
}

const outcomes = { crit: "Крит!", hit: "Попадание", miss: "Промах", fumble: "Провал", unknown: "Без КД" };
const tabs = ["Оружие", "Магия", "Проверки"] as const;

function useBarPlacement() {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const bar = ref.current!;
    const panels = Array.from(bar.closest(".vtt-root")!.querySelectorAll(".floating-panel"));
    function position() {
      const top = bar.getBoundingClientRect().top;
      const obstacles = panels.map(p => p.getBoundingClientRect()).filter(r => r.bottom > top);
      const bounds = actionBarBounds(innerWidth, obstacles);
      bar.style.left = bounds.left + "px";
      bar.style.width = bounds.width + "px";
    }
    const resize = new ResizeObserver(position);
    const move = new MutationObserver(position);
    resize.observe(bar);
    for (const panel of panels) {
      resize.observe(panel);
      move.observe(panel, { attributeFilter: ["style"] });
    }
    window.addEventListener("resize", position);
    position();
    return () => {
      window.removeEventListener("resize", position);
      resize.disconnect();
      move.disconnect();
    };
  }, []);
  return ref;
}

function QuickBar(props: Props & Details) {
  const { actor, token, unit, gm, canAct, combat, targetCombatant, combatants, selectTarget,
    openActor, socket, onArea, onRoll, selectToken, setMenu } = props;
  const { run, disabled, error } = useCommand(props);
  const barRef = useBarPlacement();
  const [tab, setTab] = useState<typeof tabs[number] | null>(null);
  const [mode, setMode] = useState<RollMode>("normal");
  const [saving, setSaving] = useState(false);
  const [receipt, setReceipt] = useState("");
  const data = actor?.data;
  const active = combat?.isActive && unit && combat.activeCombatantId === unit.id;
  const targetId = targetCombatant?.id ?? null;

  function roll(expression: string, label: string, meta?: RollCreateMeta) {
    setReceipt("");
    void run(async () => {
      const secret = gm && (token.isHidden || !!unit?.isHidden || !!actor?.isHidden);
      const ack = await onRoll(expression, (token.name + " — " + label).slice(0, 80), secret, meta);
      if (!ack) return { ok: false, error: "Нет ответа от сервера" };
      if (ack.ok) {
        const { result, attackCheck, damageMeta } = ack.entry.payload;
        setReceipt([secret && "Скрытый бросок", label, attackCheck?.targetName ?? damageMeta?.targetName,
          result && result.expression + " → " + result.total, attackCheck && outcomes[attackCheck.outcome],
          ack.entry.payload.autoApplied && "Авто · применено"]
          .filter(Boolean).join(" · "));
      }
      return ack;
    });
  }

  return <section ref={barRef} className={"token-bar" + (active ? " is-active" : "")} aria-label="Действия токена">
    <div className="row token-head">
      <Summary {...props} />
      {canAct && unit?.kind === "pc" && unit.hpCurrent === 0 &&
        <button className="chip" disabled={disabled || (unit.deathSaves?.successes ?? 0) >= 3 || (unit.deathSaves?.failures ?? 0) >= 3}
          onClick={() => void run(s => s.timeout(5000).emitWithAck("combat:deathSave", { combatantId: unit.id }))}>
          Спасбросок от смерти · {unit.deathSaves?.successes ?? 0}/{unit.deathSaves?.failures ?? 0}</button>}
      <span className="spacer" />
      {active && canAct && <button className="chip chip--primary" disabled={disabled}
        onClick={() => void run(s => s.timeout(5000).emitWithAck("combat:turn", {
          direction: "next", endTurn: { combatantId: unit.id, round: combat.round },
        }))}>Завершить ход</button>}
      {actor && <button className="chip" onClick={() => openActor(actor.id, false)}>Лист</button>}
      <button className="chip" aria-label="Меню токена" onClick={e => {
        const rect = e.currentTarget.getBoundingClientRect();
        setMenu({ tokenId: token.id, x: rect.left, y: rect.bottom });
      }}>•••</button>
      <button className="chip" aria-label="Снять выбор токена" onClick={() => selectToken(null)}>×</button>
    </div>
    {unit && !(actor && canAct) && <button className="chip" onClick={() => selectTarget(unit.id === targetId ? null : unit.id)}>
      {unit.id === targetId ? "Снять цель" : "Сделать целью"}</button>}
    {actor && data && canAct && <>
      <div className="row">
        {tabs.map(name => <button key={name} className="chip" aria-expanded={tab === name}
          onClick={() => { setTab(name === tab ? null : name); setReceipt(""); }}>{name}</button>)}
        <span className="spacer" />
        <select className="select-input" aria-label="Цель на карте" title="Shift + клик по токену в бою"
          value={targetId ?? ""} onChange={e => selectTarget(e.target.value || null)}>
          <option value="">Без цели</option>
          {combatants.map(c => <option key={c.id} value={c.id}>◎ {c.name}</option>)}
        </select>
      </div>
      {tab === "Магия" && <>
        <SpellBook compact actorId={actor.id} data={data} socket={socket} canEdit busy={disabled} dirty={false}
          target={targetCombatant} targets={combatants} select={selectTarget} onArea={onArea} />
        <button className="chip" onClick={() => openActor(actor.id, true)}>Книга заклинаний · ☆ Избранное</button>
      </>}
      {(tab === "Оружие" || tab === "Проверки") && <>
        <div className="row">
          <select className="select-input" aria-label="Режим броска" value={mode} onChange={e => setMode(e.target.value as RollMode)}>
            <option value="normal">Обычный бросок</option>
            <option value="adv">С преимуществом</option>
            <option value="dis">С помехой</option>
          </select>
          {tab === "Проверки" && <button className="chip" aria-pressed={saving} onClick={() => setSaving(!saving)}>Спасброски</button>}
          {tab === "Оружие" && !data.attacks?.length && <small>Добавь оружие в лист персонажа.</small>}
        </div>
        {tab === "Оружие" && data.attacks?.map(attack => {
          const { hitBonus, attackExpr, dmgExpr, critExpr } = weaponRolls(data, attack, mode);
          const damage: RollCreateMeta = { rollKind: "damage", targetCombatantId: targetId, damageType: attack.damageType || undefined };
          return <div key={attack.id} className="row token-weapon">
            <strong>{attack.name}</strong><span className="spacer" />
            <button className="chip chip--primary" disabled={disabled} onClick={() => roll(attackExpr, attack.name + " · атака",
              { rollKind: "attack", targetCombatantId: targetId })}>Атака {formatMod(hitBonus)}</button>
            <button className="chip chip--danger" disabled={disabled} onClick={() => roll(dmgExpr, attack.name + " · урон", damage)}>
              Урон {dmgExpr}</button>
            <button className="chip chip--danger" disabled={disabled} title={critExpr}
              onClick={() => roll(critExpr, attack.name + " · критический урон", damage)}>Крит</button>
          </div>;
        })}
        {tab === "Проверки" && <div className="row">
          {ABILITIES.map(a => {
            const bonus = saving ? getSaveBonus(data, a.key) : getAbilityMod(data.abilities[a.key]);
            return <button key={a.key} className="chip" title={a.label} disabled={disabled}
              onClick={() => roll(d20Expression(bonus, mode), (saving ? "Спасбросок · " : "Проверка · ") + a.label)}>
              {a.short} {formatMod(bonus)}</button>;
          })}
          {!saving && <select className="select-input" aria-label="Бросок навыка" value="" disabled={disabled}
            onChange={e => {
              const skill = SKILLS.find(sk => sk.key === e.target.value);
              if (skill) roll(d20Expression(getSkillBonus(data, skill.key), mode), skill.label);
            }}>
            <option value="" disabled>Навык…</option>
            {SKILLS.map(sk => <option key={sk.key} value={sk.key}>{sk.label} {formatMod(getSkillBonus(data, sk.key))}</option>)}
          </select>}
        </div>}
      </>}
      {receipt && <output>{receipt}</output>}
    </>}
    {error && <span role="alert" className="error">{error}</span>}
  </section>;
}
