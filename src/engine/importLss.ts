import {
  SKILLS,
  getAbilityMod,
  getProficiencyBonus,
  type ActorAttack,
  type ActorData,
  type InventoryItem,
  type SkillKey,
  type SkillProficiency,
  type SpellSlots,
} from "../types/dnd";
import { normalizeActorData } from "./actor";

export type AbilityKey = "str" | "dex" | "con" | "int" | "wis" | "cha";

export type LssWeapon = {
  name: string;
  ability: AbilityKey | null;
  isProficient: boolean;
  magicBonus: number;
  attackBonus: number;
  damageFormula: string;
  damageType: string;
  rawDamage: string;
};

export type LssSpellSlot = {
  max: number;
  used: number;
};

export type ParsedLssCharacter = {
  edition: string;
  name: string;
  className: string;
  subclass: string;
  level: number;
  race: string;
  background: string;
  alignment: string;
  playerName: string;
  experience: string;
  proficiency: number;
  abilities: Record<AbilityKey, number>;
  saves: Record<AbilityKey, boolean>;
  // 0 — нет, 1 — владение, 2 — компетентность (экспертиза)
  skills: Record<string, 0 | 1 | 2>;
  hp: {
    current: number;
    max: number;
    temp: number;
  };
  ac: number;
  speed: number;
  initiativeOverride: number | null;
  hitDie: string;
  hitDiceCurrent: number;
  deathSaves: {
    successes: number;
    fails: number;
  };
  weapons: LssWeapon[];
  spellcasting: {
    ability: AbilityKey | null;
    saveDc: number | null;
    attackBonus: number | null;
    slots: Record<number, LssSpellSlot>;
  };
  coins: {
    pp: number;
    gp: number;
    ep: number;
    sp: number;
    cp: number;
  };
  conditions: string[];
  avatarUrl: string | null;
  // Плоский текст, извлечённый из ProseMirror-документов
  texts: {
    proficiencies: string;
    equipment: string;
    traits: string;
    spellsByLevel: Record<number, string>;
    personality: string;
    ideals: string;
    bonds: string;
    flaws: string;
    notes: string;
  };
};

const ABILITY_KEYS: readonly AbilityKey[] = [
  "str",
  "dex",
  "con",
  "int",
  "wis",
  "cha",
];

// Нормализация ключей навыков (в LSS есть пробелы: "sleight of hand", "animal handling")
const LSS_SKILL_KEY_MAP: Record<string, string> = {
  acrobatics: "acrobatics",
  investigation: "investigation",
  athletics: "athletics",
  perception: "perception",
  survival: "survival",
  performance: "performance",
  intimidation: "intimidation",
  history: "history",
  "sleight of hand": "sleightOfHand",
  arcana: "arcana",
  medicine: "medicine",
  deception: "deception",
  nature: "nature",
  insight: "insight",
  religion: "religion",
  stealth: "stealth",
  persuasion: "persuasion",
  "animal handling": "animalHandling",
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isAbilityKey(value: unknown): value is AbilityKey {
  return (
    typeof value === "string" &&
    (ABILITY_KEYS as readonly string[]).includes(value.toLowerCase())
  );
}

function calcMod(score: number): number {
  return Math.floor((score - 10) / 2);
}

function calcProficiency(level: number): number {
  return Math.floor((Math.max(1, Math.min(20, level)) - 1) / 4) + 2;
}

function unwrapValue(value: unknown): unknown {
  if (isRecord(value) && "value" in value) {
    return value.value;
  }
  return value;
}

function readText(value: unknown): string {
  const unwrapped = unwrapValue(value);
  if (typeof unwrapped === "string") return unwrapped.trim();
  if (typeof unwrapped === "number" && Number.isFinite(unwrapped)) {
    return String(unwrapped);
  }
  return "";
}

function readNullableNumber(value: unknown): number | null {
  const unwrapped = unwrapValue(value);
  if (typeof unwrapped === "number" && Number.isFinite(unwrapped)) {
    return unwrapped;
  }
  if (typeof unwrapped === "string") {
    const cleaned = unwrapped.trim().replace(",", ".");
    if (!cleaned) return null;
    const match = cleaned.match(/^[+-]?\d+(?:\.\d+)?/);
    if (!match) return null;
    const parsed = Number(match[0]);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function readNumber(value: unknown, fallback: number): number {
  return readNullableNumber(value) ?? fallback;
}

function readProfLevel(value: unknown): 0 | 1 | 2 {
  if (value === 2 || value === "2") return 2;
  if (value === 1 || value === "1" || value === true) return 1;
  return 0;
}

function safeHttpUrl(value: unknown): string | null {
  const raw = readText(value);
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" || url.protocol === "http:"
      ? url.toString()
      : null;
  } catch {
    return null;
  }
}

// Заменяем русскую "к" на "d" только в шаблонах кубиков, не трогая слова вроде "колющий"
export function normalizeDiceText(raw: string): {
  formula: string;
  extra: string;
} {
  const replaced = raw
    .trim()
    .replace(/(\d+)\s*[кК]\s*(\d+)/g, "$1d$2")
    .replace(/(^|[\s(+-])[кК](\d+)/g, "$1d$2");

  const match = replaced.match(
    /^((?:\d*d\d+|\d+)(?:\s*[+-]\s*(?:\d*d\d+|\d+))*)\s*(.*)$/i
  );
  if (!match) {
    return { formula: "", extra: replaced };
  }
  return {
    formula: match[1].replace(/\s+/g, "").toLowerCase(),
    extra: match[2].trim(),
  };
}

// Рекурсивное извлечение текста из ProseMirror/TipTap JSON
function extractProseNode(node: unknown): string {
  if (typeof node === "string") return node;
  if (!isRecord(node)) return "";

  const type = node.type;
  if (type === "text") {
    return typeof node.text === "string" ? node.text : "";
  }
  if (type === "hardBreak") {
    return "\n";
  }

  const content = Array.isArray(node.content) ? node.content : [];
  if (type === "paragraph" || type === "heading") {
    return content.map(extractProseNode).join("").trim();
  }
  if (type === "listItem") {
    const itemText = content
      .map(extractProseNode)
      .filter((s) => s.length > 0)
      .join("\n");
    return itemText ? `• ${itemText}` : "";
  }

  const separator =
    type === "doc" || type === "bulletList" || type === "orderedList"
      ? "\n"
      : "";
  return content
    .map(extractProseNode)
    .filter((s) => (separator ? s.length > 0 : true))
    .join(separator);
}

function readRichText(block: unknown): string {
  const unwrapped = unwrapValue(block);
  if (typeof unwrapped === "string") return unwrapped.trim();
  if (isRecord(unwrapped)) {
    const doc = isRecord(unwrapped.data) ? unwrapped.data : unwrapped;
    return extractProseNode(doc).trim();
  }
  return "";
}

function unwrapLssData(raw: unknown): {
  edition: string;
  data: Record<string, unknown>;
} {
  if (!isRecord(raw)) {
    throw new Error("Ожидался JSON-объект листа Long Story Short");
  }

  const outerType = readText(raw.jsonType);
  if (outerType && outerType !== "character") {
    throw new Error(
      `Поддерживаются только персонажи (jsonType: "character"), получено: "${outerType}"`
    );
  }

  let inner: unknown = raw.data;
  if (typeof inner === "string") {
    try {
      inner = JSON.parse(inner);
    } catch {
      throw new Error("Поле data в JSON повреждено и не разбирается");
    }
  } else if (inner === undefined && isRecord(raw.stats) && isRecord(raw.vitality)) {
    // На случай, если передали уже вложенный объект data без внешней обёртки
    inner = raw;
  }

  if (!isRecord(inner)) {
    throw new Error("В JSON отсутствует объект данных персонажа (data)");
  }

  const innerType = readText(inner.jsonType);
  if (innerType && innerType !== "character") {
    throw new Error(
      `Поддерживаются только персонажи (jsonType: "character"), получено: "${innerType}"`
    );
  }

  return {
    edition: readText(raw.edition) || readText(raw.sheetEdition) || "2014",
    data: inner,
  };
}

export function parseLongStoryShortJson(rawInput: string | unknown): ParsedLssCharacter {
  let root: unknown = rawInput;
  if (typeof rawInput === "string") {
    try {
      root = JSON.parse(rawInput);
    } catch {
      throw new Error("Файл не является корректным JSON");
    }
  }

  const { edition, data } = unwrapLssData(root);

  const info = isRecord(data.info) ? data.info : {};
  const level = Math.max(1, Math.min(20, Math.round(readNumber(info.level, 1))));
  const proficiency = Math.max(
    2,
    Math.min(9, Math.round(readNumber(data.proficiency, calcProficiency(level))))
  );

  // Характеристики: берём ТОЛЬКО score, кэшированный modifier в LSS часто бывает битым (-5 / 0)
  const rawStats = isRecord(data.stats) ? data.stats : {};
  const abilities: Record<AbilityKey, number> = {
    str: 10,
    dex: 10,
    con: 10,
    int: 10,
    wis: 10,
    cha: 10,
  };
  for (const key of ABILITY_KEYS) {
    const entry = rawStats[key];
    const score = isRecord(entry) ? readNumber(entry.score, 10) : 10;
    abilities[key] = Math.max(1, Math.min(30, Math.round(score)));
  }

  // Спасброски
  const rawSaves = isRecord(data.saves) ? data.saves : {};
  const saves: Record<AbilityKey, boolean> = {
    str: false,
    dex: false,
    con: false,
    int: false,
    wis: false,
    cha: false,
  };
  for (const key of ABILITY_KEYS) {
    const entry = rawSaves[key];
    saves[key] = isRecord(entry) && entry.isProf === true;
  }

  // Навыки
  const rawSkills = isRecord(data.skills) ? data.skills : {};
  const skills: Record<string, 0 | 1 | 2> = {};
  for (const [rawKey, entry] of Object.entries(rawSkills)) {
    const canonical =
      LSS_SKILL_KEY_MAP[rawKey.toLowerCase().trim()] ??
      rawKey.trim().replace(/\s+/g, "_");
    skills[canonical] = isRecord(entry) ? readProfLevel(entry.isProf) : 0;
  }

  // Живучесть
  const vitality = isRecord(data.vitality) ? data.vitality : {};
  const hpMax = Math.max(1, Math.round(readNumber(vitality["hp-max"], 10)));
  const hpCurrent = Math.max(
    0,
    Math.min(hpMax, Math.round(readNumber(vitality["hp-current"], hpMax)))
  );
  const hpTemp = Math.max(0, Math.round(readNumber(vitality["hp-temp"], 0)));
  const ac = Math.max(0, Math.round(readNumber(vitality.ac, 10)));
  const speed = Math.max(0, Math.round(readNumber(vitality.speed, 30)));
  const initRaw = readNullableNumber(vitality.initiative);
  const initiativeOverride = initRaw === null ? null : Math.round(initRaw);

  const hitDieParsed = normalizeDiceText(readText(vitality["hit-die"]));
  const hitDie = hitDieParsed.formula || "1d8";
  const hitDiceCurrent = Math.max(
    0,
    Math.round(readNumber(vitality["hp-dice-current"], level))
  );

  // Оружие
  const rawWeapons = Array.isArray(data.weaponsList) ? data.weaponsList : [];
  const weapons: LssWeapon[] = [];
  for (const entry of rawWeapons) {
    if (!isRecord(entry)) continue;
    const name = readText(entry.name);
    if (!name) continue;

    const abilityRaw = readText(entry.ability).toLowerCase();
    const ability: AbilityKey | null = isAbilityKey(abilityRaw)
      ? abilityRaw
      : null;
    const isProficient = entry.isProf === true;
    const magicBonus = Math.round(readNumber(entry.modBonus, 0));

    // LSS хранит mod.value как "+0" и считает атаку на лету — пересчитываем сами
    const attackBonus = ability
      ? calcMod(abilities[ability]) +
        (isProficient ? proficiency : 0) +
        magicBonus
      : Math.round(readNumber(entry.mod, 0)) + magicBonus;

    const rawDamage = readText(entry.dmg);
    const dmgParsed = normalizeDiceText(rawDamage);

    weapons.push({
      name,
      ability,
      isProficient,
      magicBonus,
      attackBonus,
      damageFormula: dmgParsed.formula,
      damageType: dmgParsed.extra,
      rawDamage,
    });
  }

  // Заклинания и ячейки (лежат в data.spells, а не в корневом spells)
  const spellsInfo = isRecord(data.spellsInfo) ? data.spellsInfo : {};
  const baseObj = isRecord(spellsInfo.base) ? spellsInfo.base : {};
  const baseCode = readText(baseObj.code).toLowerCase();
  const spellAbility: AbilityKey | null = isAbilityKey(baseCode)
    ? baseCode
    : null;

  const rawSaveDc = readNullableNumber(spellsInfo.save);
  const rawSpellMod = readNullableNumber(spellsInfo.mod);
  const spellMod = spellAbility ? calcMod(abilities[spellAbility]) : null;
  const saveDc =
    rawSaveDc !== null
      ? Math.round(rawSaveDc)
      : spellMod !== null
        ? 8 + proficiency + spellMod
        : null;
  const spellAttackBonus =
    rawSpellMod !== null
      ? Math.round(rawSpellMod)
      : spellMod !== null
        ? proficiency + spellMod
        : null;

  const rawSpells = isRecord(data.spells) ? data.spells : {};
  const slots: Record<number, LssSpellSlot> = {};
  for (const [key, entry] of Object.entries(rawSpells)) {
    const slotMatch = key.match(/^slots-([1-9])$/);
    if (slotMatch) {
      const lvl = Number(slotMatch[1]);
      const max = Math.max(0, Math.round(readNumber(entry, 0)));
      if (max > 0) {
        slots[lvl] = { max, used: slots[lvl]?.used ?? 0 };
      }
      continue;
    }
    const checkMatch = key.match(/^level-([1-9])-slot-\d+$/);
    if (checkMatch && isRecord(entry) && entry.isChecked === true) {
      const lvl = Number(checkMatch[1]);
      slots[lvl] = {
        max: slots[lvl]?.max ?? 0,
        used: (slots[lvl]?.used ?? 0) + 1,
      };
    }
  }

  // Монеты
  const rawCoins = isRecord(data.coins) ? data.coins : {};
  const coins = {
    pp: Math.max(0, Math.round(readNumber(rawCoins.pp, 0))),
    gp: Math.max(0, Math.round(readNumber(rawCoins.gp, 0))),
    ep: Math.max(0, Math.round(readNumber(rawCoins.ep, 0))),
    sp: Math.max(0, Math.round(readNumber(rawCoins.sp, 0))),
    cp: Math.max(0, Math.round(readNumber(rawCoins.cp, 0))),
  };

  // Аватар (сначала webp, иначе jpeg)
  const avatar = isRecord(data.avatar) ? data.avatar : {};
  const avatarUrl = safeHttpUrl(avatar.webp) ?? safeHttpUrl(avatar.jpeg);

  // Текстовые разделы
  const rawText = isRecord(data.text) ? data.text : {};
  const spellsByLevel: Record<number, string> = {};
  for (const [key, value] of Object.entries(rawText)) {
    const m = key.match(/^spells-level-([0-9])$/);
    if (!m) continue;
    const text = readRichText(value);
    if (text) spellsByLevel[Number(m[1])] = text;
  }

  const conditions = Array.isArray(data.conditions)
    ? data.conditions
        .filter((c): c is string => typeof c === "string")
        .map((c) => c.trim())
        .filter(Boolean)
    : [];

  return {
    edition,
    name: readText(data.name) || "Безымянный персонаж",
    className: readText(info.charClass),
    subclass: readText(info.charSubclass),
    level,
    race: readText(info.race),
    background: readText(info.background),
    alignment: readText(info.alignment),
    playerName: readText(info.playerName),
    experience: readText(info.experience),
    proficiency,
    abilities,
    saves,
    skills,
    hp: { current: hpCurrent, max: hpMax, temp: hpTemp },
    ac,
    speed,
    initiativeOverride,
    hitDie,
    hitDiceCurrent,
    deathSaves: {
      successes: Math.max(
        0,
        Math.min(3, Math.round(readNumber(vitality.deathSuccesses, 0)))
      ),
      fails: Math.max(
        0,
        Math.min(3, Math.round(readNumber(vitality.deathFails, 0)))
      ),
    },
    weapons,
    spellcasting: {
      ability: spellAbility,
      saveDc,
      attackBonus: spellAttackBonus,
      slots,
    },
    coins,
    conditions,
    avatarUrl,
    texts: {
      proficiencies: readRichText(rawText.prof),
      equipment: readRichText(rawText.equipment),
      traits: readRichText(rawText.traits),
      spellsByLevel,
      personality: readRichText(rawText.personality),
      ideals: readRichText(rawText.ideals),
      bonds: readRichText(rawText.bonds),
      flaws: readRichText(rawText.flaws),
      notes: readRichText(rawText.notes) || readRichText(rawText.background),
    },
  };
}

const VALID_SKILL_KEYS = new Set<string>(SKILLS.map((s) => s.key));
const VALID_HIT_DICE = new Set<number>([6, 8, 10, 12]);

const MAX_ITEM_NAME_LEN = 80;

function splitEquipmentItems(raw: string): {
  items: InventoryItem[];
  overflowLines: string[];
} {
  const items: InventoryItem[] = [];
  const overflowLines: string[] = [];

  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    // Разбиваем по ";" и "," вне круглых скобок, чтобы списки
    // превращались в отдельные предметы, а описания внутри (...) не рвались
    const parts: string[] = [];
    let buf = "";
    let depth = 0;

    for (const ch of line) {
      if (ch === "(") depth++;
      else if (ch === ")" && depth > 0) depth--;

      if ((ch === "," || ch === ";") && depth === 0) {
        if (buf.trim()) parts.push(buf.trim());
        buf = "";
      } else {
        buf += ch;
      }
    }
    if (buf.trim()) parts.push(buf.trim());

    for (const part of parts) {
      const cleaned = part.replace(/^[-•*]\s*/, "").trim();
      if (!cleaned) continue;

      const label = cleaned[0].toUpperCase() + cleaned.slice(1);
      if (label.length > MAX_ITEM_NAME_LEN) {
        overflowLines.push(label);
        items.push({
          id: makeImportId(),
          name: `${label.slice(0, MAX_ITEM_NAME_LEN - 1).trimEnd()}…`,
          qty: 1,
        });
      } else {
        items.push({
          id: makeImportId(),
          name: label,
          qty: 1,
        });
      }
    }
  }

  return { items, overflowLines };
}

function makeImportId(): string {
  return typeof globalThis.crypto?.randomUUID === "function"
    ? globalThis.crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

// Убираем модификатор характеристики из строки урона LSS ("1d6+3" при dexMod +3 -> "1d6"),
// чтобы CharacterSheet не прибавлял его второй раз при сборке dmgExpr.
function extractDamageDice(formula: string, abilityMod: number): string {
  const cleaned = formula.trim().toLowerCase();
  if (!cleaned) return "1d4";

  const match = cleaned.match(/^(\d*d\d+)([+-]\d+)?$/);
  if (!match) return cleaned;

  const dicePart = match[1];
  if (!match[2]) return dicePart;

  const flat = Number(match[2]);
  const remainder = flat - abilityMod;
  if (remainder === 0) return dicePart;
  return `${dicePart}${remainder > 0 ? "+" : ""}${remainder}`;
}

function buildLssNotes(parsed: ParsedLssCharacter): string {
  const sections: string[] = [];

  const meta = [
    parsed.race,
    parsed.subclass ? `${parsed.className} (${parsed.subclass})` : parsed.className,
    parsed.background,
    parsed.alignment,
    parsed.edition ? `редакция ${parsed.edition}` : "",
  ].filter(Boolean);
  if (meta.length > 0) sections.push(`Профиль: ${meta.join(" · ")}`);

  const extras: string[] = [];
  if (parsed.playerName && parsed.playerName !== "-") {
    extras.push(`Игрок: ${parsed.playerName}`);
  }
  if (parsed.experience) extras.push(`Опыт: ${parsed.experience}`);
  if (parsed.initiativeOverride !== null) {
    extras.push(
      `Инициатива из LSS: ${parsed.initiativeOverride >= 0 ? "+" : ""}${parsed.initiativeOverride}`
    );
  }
  if (parsed.coins.ep > 0) extras.push(`Электрумовые монеты (ЭМ): ${parsed.coins.ep}`);
  if (parsed.conditions.length > 0) {
    extras.push(`Состояния: ${parsed.conditions.join(", ")}`);
  }
  if (extras.length > 0) sections.push(extras.join("\n"));

  if (parsed.texts.proficiencies) {
    sections.push(`Владения и языки:\n${parsed.texts.proficiencies}`);
  }
  if (parsed.texts.traits) {
    sections.push(`Умения и черты:\n${parsed.texts.traits}`);
  }

  const spellLevels = Object.keys(parsed.texts.spellsByLevel)
    .map(Number)
    .sort((a, b) => a - b);
  if (spellLevels.length > 0) {
    const blocks = spellLevels.map((lvl) => {
      const title = lvl === 0 ? "Заговоры (0 кр.)" : `${lvl} круг`;
      return `${title}:\n${parsed.texts.spellsByLevel[lvl]}`;
    });
    sections.push(`Заклинания:\n${blocks.join("\n\n")}`);
  }

  const rp: string[] = [];
  if (parsed.texts.personality) rp.push(`Черты характера:\n${parsed.texts.personality}`);
  if (parsed.texts.ideals) rp.push(`Идеалы:\n${parsed.texts.ideals}`);
  if (parsed.texts.bonds) rp.push(`Привязанности:\n${parsed.texts.bonds}`);
  if (parsed.texts.flaws) rp.push(`Слабости:\n${parsed.texts.flaws}`);
  if (parsed.texts.notes) rp.push(`Заметки:\n${parsed.texts.notes}`);
  if (rp.length > 0) sections.push(rp.join("\n\n"));

  return sections.join("\n\n");
}

export function lssToActorDraft(parsed: ParsedLssCharacter): {
  name: string;
  data: ActorData;
} {
  const skills: Partial<Record<SkillKey, SkillProficiency>> = {};
  for (const [key, rank] of Object.entries(parsed.skills)) {
    if (VALID_SKILL_KEYS.has(key)) {
      skills[key as SkillKey] = rank;
    }
  }

  const dieMatch = parsed.hitDie.match(/d(\d+)/i);
  const parsedDie = dieMatch ? Number(dieMatch[1]) : 8;
  const die = VALID_HIT_DICE.has(parsedDie) ? parsedDie : 8;

  const attacks: ActorAttack[] = parsed.weapons.map((w) => {
    const ability = w.ability ?? "str";
    const abilityMod = getAbilityMod(parsed.abilities[ability]);
    return {
      id: makeImportId(),
      name: w.name,
      ability,
      proficient: w.isProficient,
      bonusFlat: w.magicBonus,
      damageDice: extractDamageDice(w.damageFormula, abilityMod),
      damageType: w.damageType,
    };
  });

  const spellSlots: SpellSlots = {};
  for (const [lvlStr, pool] of Object.entries(parsed.spellcasting.slots)) {
    const lvl = Number(lvlStr);
    if (lvl >= 1 && lvl <= 9 && pool.max > 0) {
      spellSlots[lvl] = {
        current: Math.max(0, Math.min(pool.max, pool.max - pool.used)),
        max: pool.max,
      };
    }
  }

  const { items: inventory, overflowLines } = splitEquipmentItems(
    parsed.texts.equipment
  );
  let notes = buildLssNotes(parsed);
  if (overflowLines.length > 0) {
    notes = [
      notes,
      `Полные названия предметов (сокращены в инвентаре):\n${overflowLines.join("\n")}`,
    ]
      .filter(Boolean)
      .join("\n\n");
  }

  const className = parsed.subclass
    ? `${parsed.className} (${parsed.subclass})`
    : parsed.className;

  const data = normalizeActorData({
    level: parsed.level,
    ac: parsed.ac,
    proficiencyBonus: getProficiencyBonus(parsed.level),
    speedFt: parsed.speed,
    abilities: { ...parsed.abilities },
    hp: { ...parsed.hp },
    spellSlots,
    effects: [],
    className,
    hitDice: {
      die,
      current: Math.min(parsed.level, parsed.hitDiceCurrent),
      max: parsed.level,
    },
    exhaustion: 0,
    savingThrows: { ...parsed.saves },
    skills,
    spellcastingAbility: parsed.spellcasting.ability,
    attacks,
    inventory,
    currency: {
      cp: parsed.coins.cp,
      sp: parsed.coins.sp,
      gp: parsed.coins.gp,
      pp: parsed.coins.pp,
    },
    portraitUrl: parsed.avatarUrl ?? "",
    notes,
  });

  return { name: parsed.name, data };
}