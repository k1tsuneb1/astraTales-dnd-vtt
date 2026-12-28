import type { ActorKind } from "./dnd";

// Текстовый статус здоровья для игроков, чтобы не светить точные HP монстров
export type HealthStatus = "healthy" | "injured" | "bloodied" | "down";

// Участник боя в том виде, в котором его получает клиент.
// Для GM все числа заполнены; для игрока у NPC/монстров hp* и ac равны null.
export type CombatEdit = {
  combatantId: string;
  name: string;
  initiative: number;
  hpMax: number;
  ac: number | null;
};

export type DeathSaves = { successes: number; failures: number };

export type CombatantView = {
  id: string;
  actorId: string | null;
  name: string;
  kind: ActorKind;
  initiative: number;
  hpCurrent: number | null;
  hpMax: number | null;
  hpTemp: number | null;
  ac: number | null;
  healthStatus: HealthStatus;
  isHidden: boolean;
  conditions: string[];
  durations: Record<string, number>;
  deathSaves: DeathSaves | null;
};

// Снимок всего трекера, который сервер рассылает после каждого изменения
export type CombatStateView = {
  round: number;
  isActive: boolean;
  activeCombatantId: string | null;
  combatants: CombatantView[];
  canUndo: boolean;
  undoCount: number;
  undoLabel: string | null;
};

// Варианты изменения HP (discriminated union по полю kind)
export type HpAction =
  | { kind: "damage"; amount: number }
  | { kind: "heal"; amount: number }
  | { kind: "temp"; amount: number };

// Универсальный ответ-подтверждение на команды трекера
export type SimpleAck = { ok: true } | { ok: false; error: string };
