import {
  createDefaultActorData,
  getArmorClass,
  getProficiencyBonus,
  type ActorData,
  type SpellSlots,
} from "../types/dnd";

// Приводим старый или неполный JSON из БД к полной структуре ActorData,
// чтобы UI и механики отдыха не падали на undefined.
export function normalizeActorData(
  raw: Partial<ActorData> | null | undefined
): ActorData {
  const base = createDefaultActorData();
  if (!raw) return base;

  const level = Math.min(20, Math.max(1, Math.floor(raw.level ?? base.level)));
  const hitDice = raw.hitDice ?? { die: 8, current: level, max: level };

  const actor = {
    ...base,
    ...raw,
    level,
    // БМ всегда держим синхронизированным с уровнем
    proficiencyBonus: getProficiencyBonus(level),
    abilities: { ...base.abilities, ...(raw.abilities ?? {}) },
    hp: { ...base.hp, ...(raw.hp ?? {}) },
    spellSlots: raw.spellSlots ?? {},
    pactSlots: raw.pactSlots ? { ...raw.pactSlots } : undefined,
    effects: Array.isArray(raw.effects) ? raw.effects : [],
    hitDice: {
      die: hitDice.die,
      max: Math.max(1, hitDice.max),
      current: Math.min(Math.max(1, hitDice.max), Math.max(0, hitDice.current)),
    },
    exhaustion: Math.min(6, Math.max(0, Math.floor(raw.exhaustion ?? 0))),
    savingThrows: { ...(raw.savingThrows ?? {}) },
    skills: { ...(raw.skills ?? {}) },
    spellcastingAbility: raw.spellcastingAbility ?? null,
    attacks: Array.isArray(raw.attacks) ? raw.attacks : [],
    inventory: Array.isArray(raw.inventory) ? raw.inventory : [],
    currency: { ...base.currency!, ...(raw.currency ?? {}) },
    portraitUrl: raw.portraitUrl ?? "",
    notes: raw.notes ?? "",
  };
  actor.ac = getArmorClass(actor);
  actor.hp.current = Math.min(actor.hp.current, actor.hp.max);
  return actor;
}

// Короткий отдых в 5e: восстанавливается магия договора колдуна (кости хитов тратятся отдельно)
export function applyShortRest(input: ActorData): ActorData {
  const data = normalizeActorData(input);
  return {
    ...data,
    pactSlots: data.pactSlots
      ? { ...data.pactSlots, current: data.pactSlots.max }
      : undefined,
  };
}

// Длинный отдых по SRD 5.1:
// - HP до max, временные HP сгорают
// - Все ячейки заклинаний и магия договора восстанавливаются
// - Восстанавливается половина максимума костей хитов (минимум 1)
// - Уровень истощения снижается на 1
export function applyLongRest(input: ActorData): ActorData {
  const data = normalizeActorData(input);
  const nextSlots: SpellSlots = {};

  for (const [lvl, pool] of Object.entries(data.spellSlots ?? {})) {
    nextSlots[Number(lvl)] = { current: pool.max, max: pool.max };
  }

  const hitDice = data.hitDice ?? { die: 8, current: data.level, max: data.level };
  const recoveredDice = Math.max(1, Math.floor(hitDice.max / 2));

  return {
    ...data,
    hp: {
      current: data.hp.max,
      max: data.hp.max,
      temp: 0,
    },
    spellSlots: nextSlots,
    pactSlots: data.pactSlots
      ? { ...data.pactSlots, current: data.pactSlots.max }
      : undefined,
    hitDice: {
      ...hitDice,
      current: Math.min(hitDice.max, hitDice.current + recoveredDice),
    },
    exhaustion: Math.max(0, (data.exhaustion ?? 0) - 1),
  };
}

// Трата одной кости хитов с уже брошенным на сервере итогом (1d{die} + mod CON).
// По эррате PHB 2014 минимум лечения равен 0 (урон самому себе от отрицательного CON не наносим).
export function applyHitDieSpend(
  input: ActorData,
  rolledTotal: number
): { data: ActorData; healed: number } {
  const data = normalizeActorData(input);
  const hitDice = data.hitDice ?? { die: 8, current: 0, max: data.level };

  if (hitDice.current <= 0) {
    throw new Error("Кости хитов закончились");
  }

  const gain = Math.max(0, rolledTotal);
  const nextCurrent = Math.min(data.hp.max, data.hp.current + gain);
  const healed = nextCurrent - data.hp.current;

  return {
    healed,
    data: {
      ...data,
      hp: { ...data.hp, current: nextCurrent },
      hitDice: { ...hitDice, current: hitDice.current - 1 },
    },
  };
}
