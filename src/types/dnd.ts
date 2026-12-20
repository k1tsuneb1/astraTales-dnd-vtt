export type UserRole = "gm" | "player";
export type ActorKind = "pc" | "npc" | "monster";
export type AbilityKey = "str" | "dex" | "con" | "int" | "wis" | "cha";

export type Abilities = Record<AbilityKey, number>;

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

export type SpellSlots = Record<
  number,
  { current: number; max: number }
>;

export type ActorData = {
  level: number;
  ac: number;
  proficiencyBonus: number;
  speedFt: number;
  abilities: Abilities;
  hp: { current: number; max: number; temp: number };
  spellSlots?: SpellSlots;
  pactSlots?: { level: number; current: number; max: number };
  effects: ActiveEffect[];
  notes?: string;
};

export function getAbilityMod(score: number): number {
  return Math.floor((score - 10) / 2);
}