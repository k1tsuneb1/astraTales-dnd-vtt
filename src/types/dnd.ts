import type { TemplateConfig, TemplateDraft } from "./map";
export type UserRole = "gm" | "player";
export type ActorKind = "pc" | "npc" | "monster";
export type AbilityKey = "str" | "dex" | "con" | "int" | "wis" | "cha";
export type Abilities = Record<AbilityKey, number>;

// 0 — без владения, 1 — владение, 2 — компетентность (expertise, двойной БМ)
export type SkillProficiency = 0 | 1 | 2;

export type SkillKey =
  | "acrobatics"
  | "animalHandling"
  | "arcana"
  | "athletics"
  | "deception"
  | "history"
  | "insight"
  | "intimidation"
  | "investigation"
  | "medicine"
  | "nature"
  | "perception"
  | "performance"
  | "persuasion"
  | "religion"
  | "sleightOfHand"
  | "stealth"
  | "survival";

export const ABILITIES: readonly {
  key: AbilityKey;
  label: string;
  short: string;
}[] = [
  { key: "str", label: "Сила", short: "СИЛ" },
  { key: "dex", label: "Ловкость", short: "ЛОВ" },
  { key: "con", label: "Телосложение", short: "ТЕЛ" },
  { key: "int", label: "Интеллект", short: "ИНТ" },
  { key: "wis", label: "Мудрость", short: "МДР" },
  { key: "cha", label: "Харизма", short: "ХАР" },
];

export const SKILLS: readonly {
  key: SkillKey;
  label: string;
  ability: AbilityKey;
}[] = [
  { key: "athletics", label: "Атлетика", ability: "str" },
  { key: "acrobatics", label: "Акробатика", ability: "dex" },
  { key: "sleightOfHand", label: "Ловкость рук", ability: "dex" },
  { key: "stealth", label: "Скрытность", ability: "dex" },
  { key: "investigation", label: "Анализ", ability: "int" },
  { key: "history", label: "История", ability: "int" },
  { key: "arcana", label: "Магия", ability: "int" },
  { key: "nature", label: "Природа", ability: "int" },
  { key: "religion", label: "Религия", ability: "int" },
  { key: "perception", label: "Внимательность", ability: "wis" },
  { key: "survival", label: "Выживание", ability: "wis" },
  { key: "medicine", label: "Медицина", ability: "wis" },
  { key: "insight", label: "Проницательность", ability: "wis" },
  { key: "animalHandling", label: "Уход за животными", ability: "wis" },
  { key: "performance", label: "Выступление", ability: "cha" },
  { key: "intimidation", label: "Запугивание", ability: "cha" },
  { key: "deception", label: "Обман", ability: "cha" },
  { key: "persuasion", label: "Убеждение", ability: "cha" },
];

export type ActiveEffect = {
  id: string;
  name: string;
  concentration?: boolean;
  durationRounds?: number;
  modifiers: Array<{
    hook: "attack_roll" | "saving_throw" | "ability_check" | "damage";
    mode: "add_dice" | "add_flat" | "advantage" | "disadvantage";
    value?: string | number;
  }>;
};

export type SlotPool = { current: number; max: number };
export type SpellSlots = Record<number, SlotPool>;

export type HitDice = {
  die: number; // 6, 8, 10, 12 и т.п.
  current: number;
  max: number;
};

export type ActorAttack = {
  id: string;
  name: string;
  ability: AbilityKey;
  proficient: boolean;
  bonusFlat: number; // Например, +1 от магического оружия
  damageDice: string; // Например, "1d8" или "2d6"
  damageType: string; // Например, "рубящий"
};

export type InventoryItem = {
  id: string;
  name: string;
  qty: number;
  weight?: number;
};

export type Currency = {
  cp: number; // Медные
  sp: number; // Серебряные
  gp: number; // Золотые
  pp: number; // Платиновые
};

export type Spell = {
  favorite?: boolean;
  area?: TemplateConfig;
  id: string;
  name: string;
  level: number;
  kind: "save" | "attack" | "damage" | "heal" | "utility";
  ability: AbilityKey;
  onSave: "half" | "none";
  dice: string;
  extraDice: string;
  addModifier: boolean;
  notes: string;
};

export type SpellCast = {
  actorId: string;
  spellId: string;
  targetId: string | null;
  level: number;
  pact: boolean;
};

export type AreaCast = Omit<SpellCast, "targetId"> & {
  sceneId: string;
  placement: { template: TemplateDraft } | { templateId: string };
};

export type ActorData = {
  spells?: Spell[];
  slotRevision?: string;
  level: number;
  ac: number;
  unarmored?: boolean;
  proficiencyBonus: number;
  speedFt: number;
  abilities: Abilities;
  hp: { current: number; max: number; temp: number };
  spellSlots?: SpellSlots;
  // Отдельно от обычных слотов: магия договора колдуна восстанавливается на коротком отдыхе
  pactSlots?: { level: number; current: number; max: number };
  effects: ActiveEffect[];
  notes?: string;
  // Расширенные поля листа (необязательные — для совместимости со старыми записями)
  className?: string;
  hitDice?: HitDice;
  exhaustion?: number; // 0..6
  savingThrows?: Partial<Record<AbilityKey, boolean>>;
  skills?: Partial<Record<SkillKey, SkillProficiency>>;
  spellcastingAbility?: AbilityKey | null;
  attacks?: ActorAttack[];
  inventory?: InventoryItem[];
  currency?: Currency;
  portraitUrl?: string;
};

// Карточка актёра в том виде, в котором она улетает клиенту
export type ActorView = {
  id: string;
  campaignId: string;
  ownerId: string | null;
  ownerName: string | null;
  name: string;
  kind: ActorKind;
  isHidden: boolean;
  data: ActorData;
  updatedAt: string;
};

export type ActorSaveInput = {
  id?: string; // Если задан — обновление, если нет — создание
  name: string;
  kind: ActorKind;
  isHidden?: boolean;
  data: ActorData;
};

export type ActorRestInput = {
  actorId: string;
  kind: "short" | "long" | "hitDie";
};

export type ActorToCombatInput = {
  actorId: string;
  count?: number;
  initiativeMode: "manual" | "roll" | "group";
  initiative?: number;
  isHidden?: boolean;
};

export type ActorSaveAck =
  | { ok: true; actorId: string }
  | { ok: false; error: string };

export type ActorRestAck =
  | { ok: true; message: string; rollTotal?: number; healed?: number }
  | { ok: false; error: string };

// --- Формулы D&D 5e (работают и на сервере, и в UI) ---

export function getAbilityMod(score: number): number {
  return Math.floor((score - 10) / 2);
}

// Бонус мастерства по уровню: 1–4 (+2), 5–8 (+3), 9–12 (+4), 13–16 (+5), 17–20 (+6)
export function getProficiencyBonus(level: number): number {
  const clamped = Math.min(20, Math.max(1, Math.floor(level || 1)));
  return Math.ceil(clamped / 4) + 1;
}

export function formatMod(mod: number): string {
  return mod >= 0 ? `+${mod}` : `${mod}`;
}

export function getArmorClass(data: ActorData): number {
  return data.unarmored ? 10 + getAbilityMod(data.abilities.dex) : data.ac;
}

export function getSaveBonus(data: ActorData, ability: AbilityKey): number {
  const prof = getProficiencyBonus(data.level);
  return getAbilityMod(data.abilities[ability]) + (data.savingThrows?.[ability] ? prof : 0);
}

export function getSkillBonus(data: ActorData, skillKey: SkillKey): number {
  const skill = SKILLS.find((s) => s.key === skillKey);
  if (!skill) return 0;
  const prof = getProficiencyBonus(data.level);
  const rank = data.skills?.[skillKey] ?? 0;
  return getAbilityMod(data.abilities[skill.ability]) + prof * rank;
}

export function getPassivePerception(data: ActorData): number {
  return 10 + getSkillBonus(data, "perception");
}

export function getSpellSaveDc(data: ActorData): number | null {
  if (!data.spellcastingAbility) return null;
  const prof = getProficiencyBonus(data.level);
  return 8 + prof + getAbilityMod(data.abilities[data.spellcastingAbility]);
}

export function getSpellAttackBonus(data: ActorData): number | null {
  if (!data.spellcastingAbility) return null;
  const prof = getProficiencyBonus(data.level);
  return prof + getAbilityMod(data.abilities[data.spellcastingAbility]);
}

// Безопасный шаблон для нового персонажа
export function createDefaultActorData(): ActorData {
  return {
    level: 1,
    ac: 10,
    proficiencyBonus: 2,
    speedFt: 30,
    abilities: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
    hp: { current: 10, max: 10, temp: 0 },
    spells: [],
    spellSlots: {},
    effects: [],
    className: "",
    hitDice: { die: 8, current: 1, max: 1 },
    exhaustion: 0,
    savingThrows: {},
    skills: {},
    spellcastingAbility: null,
    attacks: [],
    inventory: [],
    currency: { cp: 0, sp: 0, gp: 0, pp: 0 },
    portraitUrl: "",
    notes: "",
  };
}
