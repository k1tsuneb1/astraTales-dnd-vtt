import { formatMod, getAbilityMod, getProficiencyBonus, type ActorData, type ActorAttack } from "../types/dnd";
import type { RollResult } from "../types/dice";
import type { AttackOutcome } from "../types/events";

// Проверяем результат броска атаки против AC цели по правилам D&D 5e:
// - Натуральная 20 на оставленном d20 — всегда крит (попадание)
// - Натуральная 1 на оставленном d20 — всегда фамбл (промах)
// - Иначе сравниваем total >= targetAc
export function evaluateAttackRoll(
  result: RollResult,
  targetAc: number | null
): { naturalRoll: number | null; outcome: AttackOutcome } {
  const d20Term = result.terms.find(
    (t) => t.kind === "dice" && t.sides === 20 && t.sign === 1
  );
  const naturalRoll =
    d20Term && d20Term.kind === "dice"
      ? (d20Term.rolls.find((r) => r.kept)?.value ?? null)
      : null;

  if (naturalRoll === 20) {
    return { naturalRoll, outcome: "crit" };
  }
  if (naturalRoll === 1) {
    return { naturalRoll, outcome: "fumble" };
  }
  if (targetAc === null) {
    return { naturalRoll, outcome: "unknown" };
  }
  return {
    naturalRoll,
    outcome: result.total >= targetAc ? "hit" : "miss",
  };
}

// Удваивает количество кубиков для критического урона (1d6+1 -> 2d6+1, d8 -> 2d8),
// не трогая плоские бонусы.
export function doubleDamageDice(expression: string): string {
  return expression.replace(/(\d*)d(\d+)/gi, (_match, countStr: string, sidesStr: string) => {
    const count = countStr ? Number(countStr) : 1;
    const doubled = Math.min(100, Math.max(1, count * 2));
    return `${doubled}d${sidesStr}`;
  });
}

export type RollMode = "normal" | "adv" | "dis";

export function d20Expression(bonus: number, mode: RollMode) {
  const die = mode === "adv" ? "2d20kh1" : mode === "dis" ? "2d20kl1" : "1d20";
  return bonus ? die + formatMod(bonus) : die;
}

export function weaponRolls(data: ActorData, attack: ActorAttack, mode: RollMode) {
  const mod = getAbilityMod(data.abilities[attack.ability]);
  const hitBonus = mod + (attack.proficient ? getProficiencyBonus(data.level) : 0) + attack.bonusFlat;
  const damageBonus = mod ? formatMod(mod) : "";
  return {
    hitBonus, attackExpr: d20Expression(hitBonus, mode),
    dmgExpr: attack.damageDice + damageBonus,
    critExpr: doubleDamageDice(attack.damageDice) + damageBonus,
  };
}
