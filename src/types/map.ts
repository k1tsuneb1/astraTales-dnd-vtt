import type { ActorKind } from "./dnd";

export type SceneView = {
  id: string;
  campaignId: string;
  name: string;
  widthCells: number;
  heightCells: number;
  gridPx: number;
  gridOffsetX: number;
  gridOffsetY: number;
  gridOpacity: number;
  backgroundUrl: string | null;
  // Клетки тумана войны в формате "x,y" (масштабируются вместе с сеткой)
  templates: PlacedTemplate[];
  fogCells: string[];
  isActive: boolean;
  createdAt: string;
};

export type TokenView = {
  hasSheet: boolean;
  id: string;
  sceneId: string;
  actorId: string | null;
  name: string;
  x: number;
  y: number;
  sizeCells: number; // 1..4 (Medium=1, Large=2, Huge=3, Gargantuan=4)
  // Для игроков у чужих NPC/монстров hp* приходят null прямо с сервера
  hpCurrent: number | null;
  hpMax: number | null;
  hpTemp: number | null;
  isHidden: boolean;
  conditions: string[];
  color: string;
  imageUrl: string | null;
  // Права на перетаскивание считает сервер для каждого сокета отдельно
  canMove: boolean;
  combatantId: string | null;
};

export type MapStateView = {
  scenes: SceneView[]; // GM видит все сцены; игрок — только активную
  activeSceneId: string | null;
  tokens: TokenView[]; // Токены активной сцены (уже без скрытых и закрытых туманом)
};

export type SceneSaveInput = {
  id?: string;
  name: string;
  widthCells: number;
  heightCells: number;
  gridPx: number;
  gridOffsetX?: number;
  gridOffsetY?: number;
  gridOpacity?: number;
  backgroundUrl?: string | null;
  setActive?: boolean;
};

export type TokenCreateInput = {
  sceneId: string;
  actorId?: string | null;
  name: string;
  x: number;
  y: number;
  sizeCells?: number;
  hpCurrent?: number | null;
  hpMax?: number | null;
  color?: string;
  imageUrl?: string | null;
  isHidden?: boolean;
};

export type TokenUpdateInput = {
  tokenId: string;
  name?: string;
  sizeCells?: number;
  color?: string;
  isHidden?: boolean;
  imageUrl?: string | null;
  hpCurrent?: number | null;
  hpMax?: number | null;
};

export type MapFogInput = {
  sceneId: string;
  mode: "add" | "remove" | "clear" | "fill";
  cells?: string[];
};

export type MapPingEvent = {
  sceneId: string;
  xCells: number;
  yCells: number;
  color: string;
  userName: string;
};

export type MapTool =
  | "select"
  | "ruler"
  | "template"
  | "ping"
  | "fog-hide"
  | "fog-reveal";

export type TemplateShape = "circle" | "cone" | "cube" | "line";
export type FogShape = "brush" | "rect";

export type TemplateConfig = {
  shape: TemplateShape;
  sizeFt: number;
  lineWidthFt: number;
};

export type TemplateDraft = {
  shape: TemplateShape;
  // Координаты в клетках (дробные), чтобы не съезжали при смене gridPx
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  sizeFt: number;
  lineWidthFt: number;
  color: string;
};

export type PlacedTemplate = TemplateDraft & { id: string; ownerId: string };

export type TemplateChangeInput = { sceneId: string } & (
  | { action: "add"; template: TemplateDraft }
  | { action: "remove"; ids: string[] }
);

export type MapSaveAck =
  | { ok: true; id: string }
  | { ok: false; error: string };

export type TokenToCombatInput = {
  tokenId: string;
  initiativeMode: "roll" | "manual";
  initiative?: number;
  kind?: ActorKind;
};
