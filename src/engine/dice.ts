import { randomInt } from "node:crypto";
// Типы живут в отдельном файле без node:crypto, чтобы их мог импортировать фронтенд
import type {
  DiceTermResult,
  DieRoll,
  FlatTermResult,
  KeepMode,
  RngFn,
  RollResult,
  RollTermResult,
} from "../types/dice";

// Реэкспорт, чтобы старые импорты типов из dice.ts продолжали работать
export type {
  DiceTermResult,
  DieRoll,
  FlatTermResult,
  KeepMode,
  RngFn,
  RollResult,
  RollTermResult,
};

// Проверка всей формулы целиком (разрешает числа, NdM, NdMkhK/klK, + и -)
const FULL_EXPR =
  /^[+-]?(?:\d*d\d+(?:k[hl]\d+)?|\d+)(?:[+-](?:\d*d\d+(?:k[hl]\d+)?|\d+))*$/;
// Вытаскивает отдельные слагаемые вместе со знаком
const TOKEN_EXPR = /([+-]?)(\d*d\d+(?:k[hl]\d+)?|\d+)/g;
// Разбирает конкретный куб: кол-во, грани, режим keep и сколько оставить
const DICE_PART = /^(\d*)d(\d+)(?:(kh|kl)(\d+))?$/;

// randomInt(min, max) в Node включает min и НЕ включает max, поэтому sides + 1
const defaultRng: RngFn = (sides) => randomInt(1, sides + 1);

export function roll(expression: string, rng: RngFn = defaultRng): RollResult {
  const normalized = expression.toLowerCase().replace(/\s+/g, "");
  if (!FULL_EXPR.test(normalized)) {
    throw new Error(`Некорректная формула броска: "${expression}"`);
  }

  const terms: RollTermResult[] = [];
  let total = 0;

  for (const match of normalized.matchAll(TOKEN_EXPR)) {
    const sign: 1 | -1 = match[1] === "-" ? -1 : 1;
    const body = match[2];

    if (body.includes("d")) {
      const diceMatch = body.match(DICE_PART);
      if (!diceMatch) {
        throw new Error(`Ошибка разбора кубов: "${body}"`);
      }

      // Если перед "d" нет числа (например, "d20"), считаем что куб один
      const count = diceMatch[1] ? Number(diceMatch[1]) : 1;
      const sides = Number(diceMatch[2]);
      const keepMode = diceMatch[3] as KeepMode | undefined;
      const keepCount = diceMatch[4] ? Number(diceMatch[4]) : undefined;

      // Лимиты против случайных или злонамеренных формул вроде "999999d999"
      if (count < 1 || count > 100 || sides < 1 || sides > 1000) {
        throw new Error(`Допустимо 1–100 кубов с 1–1000 гранями: "${body}"`);
      }

      if (keepMode !== undefined && keepCount !== undefined) {
        if (keepCount < 1 || keepCount > count) {
          throw new Error(`Некорректный keep в "${body}"`);
        }
      }

      const rawRolls = Array.from({ length: count }, () => rng(sides));
      const keptIndices = new Set<number>();

      if (keepMode !== undefined && keepCount !== undefined) {
        // Сортируем индексы по значению, чтобы при дублях оставить ровно keepCount штук
        const ranked = rawRolls
          .map((value, index) => ({ value, index }))
          .sort((a, b) =>
            keepMode === "kh" ? b.value - a.value : a.value - b.value
          );
        for (const item of ranked.slice(0, keepCount)) {
          keptIndices.add(item.index);
        }
      } else {
        for (let i = 0; i < count; i++) keptIndices.add(i);
      }

      const rolls: DieRoll[] = rawRolls.map((value, index) => ({
        value,
        kept: keptIndices.has(index),
      }));

      const sum = rolls.reduce((acc, r) => (r.kept ? acc + r.value : acc), 0);
      const subtotal = sign * sum;
      total += subtotal;

      const term: DiceTermResult = {
        kind: "dice",
        sign,
        count,
        sides,
        rolls,
        subtotal,
      };
      if (keepMode !== undefined && keepCount !== undefined) {
        term.keep = { mode: keepMode, count: keepCount };
      }
      terms.push(term);
    } else {
      // Плоский модификатор (например, +4 или -2)
      const value = Number(body);
      const subtotal = sign * value;
      total += subtotal;
      terms.push({ kind: "flat", sign, value, subtotal });
    }
  }

  return { expression: normalized, terms, total };
}