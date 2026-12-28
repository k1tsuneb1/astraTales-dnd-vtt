import type { DeathSaves, HealthStatus, HpAction } from "../types/combat";

export type HpValues = {
  hpCurrent: number;
  hpMax: number;
  hpTemp: number;
};

// Правила D&D 5e для урона, лечения и временных хитов — без БД и сети, легко тестировать
export function applyHpChange(
  current: number,
  max: number,
  temp: number,
  action: HpAction
): HpValues {
  if (!Number.isInteger(action.amount) || action.amount < 0) {
    throw new Error("Значение HP должно быть целым неотрицательным числом");
  }

  if (action.kind === "damage") {
    // Урон сначала снимает временные HP, остаток идёт в обычные (но не ниже 0)
    const absorbed = Math.min(temp, action.amount);
    const remainingDamage = action.amount - absorbed;
    return {
      hpCurrent: Math.max(0, current - remainingDamage),
      hpMax: max,
      hpTemp: temp - absorbed,
    };
  }

  if (action.kind === "heal") {
    // Лечение не превышает максимум и не затрагивает временные HP
    return {
      hpCurrent: Math.min(max, current + action.amount),
      hpMax: max,
      hpTemp: temp,
    };
  }

  // В 5e временные хиты не складываются — всегда остаётся большее значение
  return {
    hpCurrent: current,
    hpMax: max,
    hpTemp: Math.max(temp, action.amount),
  };
}

export function getHealthStatus(current: number, max: number): HealthStatus {
  if (current <= 0) return "down";
  // "Окровавлен" (bloodied): половина максимума или меньше
  if (current <= max / 2) return "bloodied";
  if (current < max) return "injured";
  return "healthy";
}

export function resolveDeathSave(current: DeathSaves | null, die: number) {
  const { successes, failures } = current ?? { successes: 0, failures: 0 };
  if (successes >= 3 || failures >= 3) throw new Error("Спасброски уже завершены");
  if (die === 20) return { hp: 1, saves: null };
  return {
    hp: 0,
    saves: {
      successes: successes + (die >= 10 ? 1 : 0),
      failures: Math.min(3, failures + (die === 1 ? 2 : die < 10 ? 1 : 0)),
    },
  };
}

export function tickDurations(conditions: string[], durations: Record<string, number>) {
  const remaining = Object.entries(durations).filter(([, n]) => n > 1);
  return {
    conditions: conditions.filter(name => durations[name] !== 1),
    durations: Object.fromEntries(remaining.map(([name, n]) => [name, n - 1])),
  };
}
