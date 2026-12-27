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