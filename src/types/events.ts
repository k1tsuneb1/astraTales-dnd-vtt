import type { RollResult } from "./dice";
import type {
  ActorKind,
  ActorRestAck,
  ActorRestInput,
  ActorSaveAck,
  ActorSaveInput,
  ActorToCombatInput,
  ActorView,
  UserRole,
} from "./dnd";
import type { CombatStateView, HpAction, SimpleAck } from "./combat";
import type {
  MapFogInput,
  MapPingEvent,
  MapSaveAck,
  MapStateView,
  SceneSaveInput,
  TokenCreateInput,
  TokenUpdateInput,
  TokenToCombatInput,
} from "./map";

export type SessionUser = {
  id: string;
  campaignId: string;
  name: string;
  role: UserRole;
};

export type RollKind = "generic" | "attack" | "damage";
export type AttackOutcome = "crit" | "hit" | "miss" | "fumble" | "unknown";

export type AttackCheckMeta = {
  targetCombatantId: string;
  targetName: string;
  targetKind: ActorKind;
  // Для игроков у NPC/монстров AC скрывается (null прямо с сервера)
  targetAc: number | null;
  naturalRoll: number | null;
  outcome: AttackOutcome;
};

export type DamageRollMeta = {
  targetCombatantId: string | null;
  targetName: string | null;
  damageType?: string;
};

export type RollCreateMeta = {
  rollKind?: RollKind;
  targetCombatantId?: string | null;
  damageType?: string;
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
    rollKind?: RollKind;
    attackCheck?: AttackCheckMeta;
    damageMeta?: DamageRollMeta;
  };
  createdAt: string;
};

export type RollAck =
  | { ok: true; entry: CombatLogEntry }
  | { ok: false; error: string };

// События от клиента к серверу
export interface ClientToServerEvents {
  "roll:create": (
    input: {
      expression: string;
      label?: string;
      isSecret?: boolean;
      rollKind?: RollKind;
      targetCombatantId?: string | null;
      damageType?: string;
    },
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
  "combat:undo": (callback: (ack: SimpleAck) => void) => void;
  "actor:save": (
    input: ActorSaveInput,
    callback: (ack: ActorSaveAck) => void
  ) => void;
  "actor:delete": (
    input: { actorId: string },
    callback: (ack: SimpleAck) => void
  ) => void;
  "actor:rest": (
    input: ActorRestInput,
    callback: (ack: ActorRestAck) => void
  ) => void;
  "actor:toCombat": (
    input: ActorToCombatInput,
    callback: (ack: SimpleAck) => void
  ) => void;
  "scene:save": (
    input: SceneSaveInput,
    callback: (ack: MapSaveAck) => void
  ) => void;
  "scene:activate": (
    input: { sceneId: string },
    callback: (ack: SimpleAck) => void
  ) => void;
  "scene:delete": (
    input: { sceneId: string },
    callback: (ack: SimpleAck) => void
  ) => void;
  "scene:fog": (
    input: MapFogInput,
    callback: (ack: SimpleAck) => void
  ) => void;
  "token:create": (
    input: TokenCreateInput,
    callback: (ack: MapSaveAck) => void
  ) => void;
  "token:move": (
    input: { tokenId: string; x: number; y: number },
    callback: (ack: SimpleAck) => void
  ) => void;
  "token:update": (
    input: TokenUpdateInput,
    callback: (ack: SimpleAck) => void
  ) => void;
  "token:delete": (
    input: { tokenId: string },
    callback: (ack: SimpleAck) => void
  ) => void;
  "map:ping": (
    input: { sceneId: string; xCells: number; yCells: number },
    callback: (ack: SimpleAck) => void
  ) => void;
  "token:linkCombatant": (
    input: { tokenId: string; combatantId: string | null },
    callback: (ack: SimpleAck) => void
  ) => void;
  "token:toCombat": (
    input: TokenToCombatInput,
    callback: (ack: MapSaveAck) => void
  ) => void;
}

// События от сервера к клиенту
export interface ServerToClientEvents {
  "log:history": (entries: CombatLogEntry[]) => void;
  "log:new": (entry: CombatLogEntry) => void;
  "combat:state": (state: CombatStateView) => void;
  "actors:state": (actors: ActorView[]) => void;
  "map:state": (state: MapStateView) => void;
  "map:ping": (ping: MapPingEvent) => void;
}

export interface SocketData {
  user: SessionUser;
}