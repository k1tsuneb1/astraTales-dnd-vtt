// Чистые типы без импортов из Node.js — безопасно подключать и на сервере, и в браузере
export type KeepMode = "kh" | "kl";

export type DieRoll = {
  value: number;
  kept: boolean; // false для отброшенных кубов (например, меньший d20 при преимуществе)
};

export type DiceTermResult = {
  kind: "dice";
  sign: 1 | -1;
  count: number;
  sides: number;
  keep?: { mode: KeepMode; count: number };
  rolls: DieRoll[];
  subtotal: number;
};

export type FlatTermResult = {
  kind: "flat";
  sign: 1 | -1;
  value: number;
  subtotal: number;
};

export type RollTermResult = DiceTermResult | FlatTermResult;

export type RollResult = {
  expression: string;
  terms: RollTermResult[];
  total: number;
};

export type RngFn = (sides: number) => number;