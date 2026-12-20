import type { RollResult } from "./dice";
import type { ActorKind, UserRole } from "./dnd";
import type { CombatStateView, HpAction, SimpleAck } from "./combat";

export type SessionUser = {
  id: string;
  campaignId: string;
  name: string;
  role: UserRole;
};

export type CombatLogEntry = {
  id: string;
  eventType: string;
  isSecret: boolean;
  userId: string | null;
  userName: string | null;
  payload: {
    label: string;
    result: RollResult;
  };
  createdAt: string;
};

export type RollAck =
  | { ok: true; entry: CombatLogEntry }
  | { ok: false; error: string };

// События от клиента к серверу
export interface ClientToServerEvents {
  "roll:create": (
    input: { expression: string; label?: string; isSecret?: boolean },
    callback: (ack: RollAck) => void
  ) => void;
  "combat:add": (
    input: {
      name: string;
      kind: ActorKind;
      initiative: number;
      hpMax: number;
      ac?: number | null;
      isHidden?: boolean;
    },
    callback: (ack: SimpleAck) => void
  ) => void;
  "combat:remove": (
    input: { combatantId: string },
    callback: (ack: SimpleAck) => void
  ) => void;
  "combat:hp": (
    input: { combatantId: string; action: HpAction },
    callback: (ack: SimpleAck) => void
  ) => void;
  "combat:toggleCondition": (
    input: { combatantId: string; condition: string },
    callback: (ack: SimpleAck) => void
  ) => void;
  "combat:toggleHidden": (
    input: { combatantId: string },
    callback: (ack: SimpleAck) => void
  ) => void;
  "combat:turn": (
    input: { direction: "next" | "prev" },
    callback: (ack: SimpleAck) => void
  ) => void;
  "combat:toggleActive": (
    input: { active: boolean },
    callback: (ack: SimpleAck) => void
  ) => void;
  "combat:clear": (callback: (ack: SimpleAck) => void) => void;
}

// События от сервера к клиенту
export interface ServerToClientEvents {
  "log:history": (entries: CombatLogEntry[]) => void;
  "log:new": (entry: CombatLogEntry) => void;
  "combat:state": (state: CombatStateView) => void;
}

export interface SocketData {
  user: SessionUser;
}