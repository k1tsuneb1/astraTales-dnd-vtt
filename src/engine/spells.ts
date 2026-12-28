import {
  ABILITIES, formatMod, getAbilityMod, getSaveBonus, getSpellAttackBonus, getSpellSaveDc,
  type ActorData, type ActorKind, type SpellCast,
} from "../types/dnd";
import type { CombatLogEntry } from "../types/events";
import { evaluateAttackRoll } from "./attack";
import { roll, type RngFn } from "./dice";

export type SpellTarget = {
  id: string | null;
  tokenId?: string;
  name: string;
  kind: ActorKind;
  ac: number | null;
  data: ActorData | null;
  privateSheet: boolean;
};

export function castSpell(caster: ActorData, name: string, input: SpellCast, target: SpellTarget | null, rng?: RngFn) {
  const { data, payloads } = castAtTargets(caster, name, input, [target], rng);
  return { data, payload: payloads[0] };
}

export function castAtTargets(caster: ActorData, name: string, input: SpellCast, targets: (SpellTarget | null)[], rng?: RngFn) {
  const spell = caster.spells?.find(s => s.id === input.spellId);
  if (!spell) throw new Error("Сохрани заклинание в книге");
  const { level, pact } = input;
  if (!targets.length) throw new Error("Нет целей в области");
  if (targets.length > 1 && spell.kind === "attack") throw new Error("Для атаки выбери одну цель");
  if (input.targetId && !targets[0]) throw new Error("Цель недоступна");
  if (targets.includes(null) && (spell.kind === "save" || spell.kind === "attack")) throw new Error("Выбери цель в бою");
  const data = { ...caster };
  if (spell.level === 0) {
    if (level || pact) throw new Error("Заговор не требует ячейки");
  } else {
    const pool = pact ? caster.pactSlots : caster.spellSlots?.[level];
    if (level < spell.level || (pact && caster.pactSlots?.level !== level) || !pool || pool.current < 1 || pool.current > pool.max) {
      throw new Error("Нет доступной ячейки этого круга");
    }
    const updated = { ...pool, current: pool.current - 1 };
    if (pact) data.pactSlots = { ...updated, level };
    else data.spellSlots = { ...caster.spellSlots, [level]: updated };
  }

  const dc = getSpellSaveDc(caster);
  const bonus = getSpellAttackBonus(caster);
  if ((spell.kind === "attack" || spell.kind === "save" || (spell.kind !== "utility" && spell.addModifier)) && dc === null) {
    throw new Error("Выбери базовую характеристику заклинаний");
  }
  const rank = level ? level + " кр." + (pact ? " · договор" : "") : "заговор";
  // Расход ячейки и бросок урона общие, спасбросок выполняется для каждой цели.
  let sharedRoll: CombatLogEntry["payload"]["result"];
  const payloads = targets.map(target => {
    const label = name + " · " + spell.name + " · " + rank + (target ? " → " + target.name : "");
    const meta: NonNullable<CombatLogEntry["payload"]["spell"]> = {
      areaTokenId: target?.tokenId, outcome: "", amount: 0, heal: spell.kind === "heal",
    };
    const payload: CombatLogEntry["payload"] = { label, spell: meta,
      damageMeta: { targetCombatantId: target?.id ?? null, targetName: target?.name ?? null } };
    let multiplier = 1;
    let critical = false;
    if (spell.kind === "save" && target && dc !== null) {
      if (!target.data) throw new Error("Для спасброска нужен участник боя с привязанным листом");
      const save = getSaveBonus(target.data, spell.ability);
      meta.check = roll("1d20" + formatMod(save), rng);
      meta.hideCheck = target.kind !== "pc" || target.privateSheet;
      const passed = meta.check.total >= dc;
      const short = ABILITIES.find(a => a.key === spell.ability)!.short;
      meta.outcome = "Спасбросок " + short + " · СЛ " + dc + " · " + (passed ? "Успех" : "Провал");
      if (passed) multiplier = spell.onSave === "half" ? 0.5 : 0;
    }
    if (spell.kind === "attack" && target && bonus !== null) {
      meta.check = roll("1d20" + formatMod(bonus), rng);
      const { outcome } = evaluateAttackRoll(meta.check, target.ac);
      if (outcome === "unknown") meta.needsRuling = true;
      critical = outcome === "crit";
      meta.outcome = { crit: "Критическое попадание", hit: "Попадание", miss: "Промах",
        fumble: "Критический промах", unknown: "Сравни с КД цели" }[outcome];
      if (outcome === "miss" || outcome === "fumble") multiplier = 0;
    }
    if (spell.kind !== "utility" && spell.dice && (spell.kind !== "attack" || multiplier)) {
      let formula = spell.dice;
      const steps = spell.level ? level - spell.level : [5, 11, 17].filter(n => caster.level >= n).length;
      if (spell.extraDice) {
        const term = /^[+-]/.test(spell.extraDice) ? spell.extraDice : "+" + spell.extraDice;
        formula += term.repeat(steps);
      }
      if (spell.addModifier && caster.spellcastingAbility) {
        formula += formatMod(getAbilityMod(caster.abilities[caster.spellcastingAbility]));
      }
      // Крит удваивает только кости. Дублируем слагаемые без усечения больших пулов.
      if (critical) formula = formula.replace(/(\d+d\d+)/g, (term, _m, pos: number) =>
        term + (formula[pos - 1] === "-" ? "-" : "+") + term);
      payload.result = sharedRoll ??= roll(formula, rng);
      meta.amount = Math.max(0, Math.floor(payload.result.total * multiplier));
      if (multiplier === 0.5) meta.outcome += " · Половина";
      if (meta.heal) meta.amount = Math.max(1, meta.amount);
    }
    if (spell.kind === "utility" && spell.notes) payload.label += "\n" + spell.notes;
    return payload;
  });
  return { data, payloads };
}
