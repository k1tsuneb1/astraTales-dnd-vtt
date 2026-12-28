import { z } from "zod";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Регулярка вместо z.string().uuid() — одинаково работает без предупреждений в Zod v3 и v4
export const UuidSchema = z.string().regex(UUID_RE, "Некорректный UUID");

// Разрешаем пустую строку, относительный путь с одного "/" (например, /uploads/...)
// и абсолютные http:// / https:// ссылки (запрещаем "//", пробелы и javascript:)
const SafeImageUrlSchema = z
  .string()
  .trim()
  .max(2048)
  .refine(
    (val) => {
      if (val === "") return true;
      if (val.startsWith("/") && !val.startsWith("//")) {
        return !/[\s\\]/.test(val);
      }
      try {
        const parsed = new URL(val);
        return parsed.protocol === "http:" || parsed.protocol === "https:";
      } catch {
        return false;
      }
    },
    "Ссылка на изображение должна начинаться с http://, https:// или /"
  );

// Авторизация при рукопожатии WebSocket
export const SocketAuthSchema = z.object({
  campaignId: UuidSchema,
});

export const LogPageSchema = z.object({
  query: z.string().trim().max(120),
  filter: z.enum(["all", "roll", "combat", "chat", "whisper"]),
  before: z.string().regex(/^[1-9]\d{0,18}$/)
    .refine(v => v.length < 19 || v <= "9223372036854775807").optional(),
});

export const ChatSendSchema = z.object({
  text: z.string().trim().min(1, "Напиши сообщение").max(2000, "Максимум 2000 символов"),
  recipientId: UuidSchema.nullable(),
});

export const RollCreateSchema = z.object({
  expression: z
    .string()
    .trim()
    .min(1, "Формула броска не может быть пустой")
    .max(200, "Формула слишком длинная"),
  label: z
    .string()
    .trim()
    .max(80, "Подпись должна быть не длиннее 80 символов")
    .optional(),
  isSecret: z.boolean().optional(),
  rollKind: z.enum(["generic", "attack", "damage"]).optional(),
  targetCombatantId: UuidSchema.nullable().optional(),
  damageType: z.string().trim().max(40).optional(),
});

// Discriminated union по полю kind: тип на выходе полностью совпадает с HpAction
export const HpActionSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("damage"),
    amount: z.number().int("Урон должен быть целым числом").min(0).max(9999),
  }),
  z.object({
    kind: z.literal("heal"),
    amount: z.number().int("Лечение должно быть целым числом").min(0).max(9999),
  }),
  z.object({
    kind: z.literal("temp"),
    amount: z.number().int("Врем. HP должны быть целым числом").min(0).max(9999),
  }),
]);

export const CombatAddSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Имя обязательно")
    .max(60, "Имя должно быть не длиннее 60 символов"),
  kind: z.enum(["pc", "npc", "monster"]),
  initiative: z
    .number()
    .int("Инициатива должна быть целым числом")
    .min(-20, "Инициатива от -20 до 100")
    .max(100, "Инициатива от -20 до 100"),
  hpMax: z
    .number()
    .int("Max HP должен быть целым числом")
    .min(1, "Max HP от 1 до 9999")
    .max(9999, "Max HP от 1 до 9999"),
  ac: z
    .number()
    .int("AC должен быть целым числом")
    .min(0, "AC от 0 до 99")
    .max(99, "AC от 0 до 99")
    .nullable()
    .optional(),
  isHidden: z.boolean().optional(),
});

export const CombatIdSchema = z.object({
  combatantId: UuidSchema,
});

export const CombatEditSchema = CombatIdSchema.extend({
  name: z.string().trim().min(1).max(64),
  hpMax: CombatAddSchema.shape.hpMax,
  initiative: CombatAddSchema.shape.initiative,
  ac: z.number().int().min(0).max(99).nullable(),
});

export const CombatHpSchema = z.object({
  combatantId: UuidSchema,
  action: HpActionSchema,
});

export const CombatToggleConditionSchema = z.object({
  combatantId: UuidSchema,
  rounds: z.number().int().min(1).max(100).optional(),
  condition: z
    .string()
    .trim()
    .min(1, "Состояние не может быть пустым")
    .max(40, "Максимум 40 символов"),
});

export const CombatTurnSchema = z.object({
  endTurn: z.object({ combatantId: UuidSchema, round: z.number().int().positive() }).optional(),
  direction: z.enum(["next", "prev"]),
});

export const CombatToggleActiveSchema = z.object({
  active: z.boolean(),
});

// Хелпер: прогоняет неизвестный payload от клиента через схему.
// При успехе возвращает уже типизированные и очищенные (.trim()) данные,
// при ошибке кидает Error с первым сообщением — его поймают обработчики сокетов.
export function parseInput<TOutput>(
  schema: z.ZodType<TOutput>,
  input: unknown
): TOutput {
  const result = schema.safeParse(input);
  if (!result.success) {
    const first = result.error.issues[0];
    const field = first?.path.length ? `${first.path.join(".")}: ` : "";
    throw new Error(first ? `${field}${first.message}` : "Некорректные данные");
  }
  return result.data;
}
// --- Схемы листа персонажа ---

const AbilityKeySchema = z.enum(["str", "dex", "con", "int", "wis", "cha"]);
const AbilityScoreSchema = z.number().int().min(1).max(30);
const SlotPoolSchema = z.object({
  current: z.number().int().min(0).max(20),
  max: z.number().int().min(0).max(20),
});

const spellDice = z.string().max(40)
  .transform(raw => raw.toLowerCase().replace(/\s+/g, "").replace(/(^|[+-])d/g, (_, sign) => sign + "1d"))
  .refine(formula => !formula || (
    formula.length <= 40 &&
    formula.replace(/^[+-]/, "").split(/[+-]/).every(term =>
      /^(?:[1-9]\d?d(?:4|6|8|10|12|20|100)|\d{1,4})$/.test(term))
  ), "Укажи формулу вида 2d6+3");

const AreaConfigSchema = z.object({
  shape: z.enum(["circle", "cube", "line", "cone"]),
  sizeFt: z.number().int().min(5).max(120).multipleOf(5),
  lineWidthFt: z.number().int().min(5).max(30).multipleOf(5),
});

const SpellSchema = z.object({
  favorite: z.boolean().optional(),
  area: AreaConfigSchema.optional(),
  id: z.string().min(1).max(64), name: z.string().trim().min(1).max(80),
  level: z.number().int().min(0).max(9),
  kind: z.enum(["save", "attack", "damage", "heal", "utility"]),
  ability: AbilityKeySchema, onSave: z.enum(["half", "none"]),
  dice: spellDice, extraDice: spellDice, addModifier: z.boolean(),
  notes: z.string().trim().max(600),
}).refine(s => s.dice || s.kind === "utility" || s.kind === "save", "Заполни формулу заклинания");

export const SpellCastSchema = z.object({
  actorId: UuidSchema, spellId: z.string().min(1).max(64),
  targetId: UuidSchema.nullable(), level: z.number().int().min(0).max(9), pact: z.boolean(),
});

export const ActorDataSchema = z.object({
  slotRevision: UuidSchema.optional(),
  spells: z.array(SpellSchema).max(150)
    .refine(list => new Set(list.map(s => s.id)).size === list.length, "Повтор заклинания").optional(),
  level: z.number().int().min(1).max(20),
  unarmored: z.boolean().optional(),
  ac: z.number().int().min(0).max(99),
  proficiencyBonus: z.number().int().min(2).max(6),
  speedFt: z.number().int().min(0).max(300),
  abilities: z.object({
    str: AbilityScoreSchema,
    dex: AbilityScoreSchema,
    con: AbilityScoreSchema,
    int: AbilityScoreSchema,
    wis: AbilityScoreSchema,
    cha: AbilityScoreSchema,
  }),
  hp: z.object({
    current: z.number().int().min(0).max(9999),
    max: z.number().int().min(1).max(9999),
    temp: z.number().int().min(0).max(9999),
  }),
  // Ключи слотов приходят по JSON строками ("1".."9") — проверяем оба случая безопасно для Zod v3/v4
  spellSlots: z
    .record(z.string(), SlotPoolSchema)
    .refine(
      (obj) => Object.keys(obj).every((k) => /^[1-9]$/.test(k)),
      "Уровень ячеек должен быть от 1 до 9"
    )
    .optional(),
  pactSlots: z
    .object({
      level: z.number().int().min(1).max(9),
      current: z.number().int().min(0).max(10),
      max: z.number().int().min(0).max(10),
    })
    .optional(),
  effects: z.array(
    z.object({
      id: z.string().min(1).max(60),
      name: z.string().min(1).max(60),
      concentration: z.boolean().optional(),
      durationRounds: z.number().int().min(0).max(1000).optional(),
      modifiers: z.array(
        z.object({
          hook: z.enum(["attack_roll", "saving_throw", "ability_check", "damage"]),
          mode: z.enum(["add_dice", "add_flat", "advantage", "disadvantage"]),
          value: z.union([z.string().max(40), z.number()]).optional(),
        })
      ),
    })
  ),
  notes: z.string().max(10000).optional(),
  className: z.string().max(80).optional(),
  hitDice: z
    .object({
      die: z.number().int().min(4).max(20),
      current: z.number().int().min(0).max(40),
      max: z.number().int().min(1).max(40),
    })
    .optional(),
  exhaustion: z.number().int().min(0).max(6).optional(),
  savingThrows: z.record(z.string(), z.boolean()).optional(),
  skills: z
    .record(z.string(), z.union([z.literal(0), z.literal(1), z.literal(2)]))
    .optional(),
  spellcastingAbility: AbilityKeySchema.nullable().optional(),
  attacks: z
    .array(
      z.object({
        id: z.string().min(1).max(60),
        name: z.string().trim().min(1).max(60),
        ability: AbilityKeySchema,
        proficient: z.boolean(),
        bonusFlat: z.number().int().min(-10).max(20),
        damageDice: z.string().trim().min(1).max(40),
        damageType: z.string().trim().max(40),
      })
    )
    .max(30)
    .optional(),
  inventory: z
    .array(
      z.object({
        id: z.string().min(1).max(60),
        name: z.string().trim().min(1).max(80),
        qty: z.number().int().min(0).max(99999),
        weight: z.number().min(0).max(99999).optional(),
      })
    )
    .max(200)
    .optional(),
  currency: z
    .object({
      cp: z.number().int().min(0).max(9999999),
      sp: z.number().int().min(0).max(9999999),
      gp: z.number().int().min(0).max(9999999),
      pp: z.number().int().min(0).max(9999999),
    })
    .optional(),
  // Запрещаем схемы вроде javascript: — только пустая строка или http/https
  portraitUrl: SafeImageUrlSchema.optional(),
});

export const ActorSaveSchema = z.object({
  id: UuidSchema.optional(),
  name: z
    .string()
    .trim()
    .min(1, "Имя обязательно")
    .max(60, "Имя не длиннее 60 символов"),
  kind: z.enum(["pc", "npc", "monster"]),
  isHidden: z.boolean().optional(),
  data: ActorDataSchema,
});

export const ActorIdSchema = z.object({
  actorId: UuidSchema,
});

export const ActorAssignSchema = ActorIdSchema.extend({
  ownerId: UuidSchema.nullable(),
});

export const ActorRestSchema = z.object({
  actorId: UuidSchema,
  kind: z.enum(["short", "long", "hitDie"]),
});

export const ActorToCombatSchema = z.object({
  actorId: UuidSchema,
  count: z.number().int().min(1).max(10).optional(),
  initiativeMode: z.enum(["manual", "roll", "group"]),
  initiative: z.number().int().min(-20).max(100).optional(),
  isHidden: z.boolean().optional(),
});

// --- Схемы 2D-карты, сцен, тумана и токенов ---

const HexColorSchema = z
  .string()
  .regex(/^#[0-9a-f]{6}$/i, "Цвет должен быть в формате #rrggbb");

// Разрешаем http/https либо локальный путь вида /maps/cave.webp (блокируем javascript: и //)
const MapImageUrlSchema = z
  .string()
  .trim()
  .max(500)
  .refine(
    (val) =>
      val === "" ||
      /^https?:\/\//i.test(val) ||
      (val.startsWith("/") && !val.startsWith("//")),
    "URL должен начинаться с http://, https:// или /"
  )
  .nullable()
  .optional();

const CellCoordSchema = z
  .string()
  .regex(/^\d{1,3},\d{1,3}$/, "Некорректная координата клетки");

export const SceneSaveSchema = z.object({
  id: UuidSchema.optional(),
  name: z.string().trim().min(1, "Название обязательно").max(60),
  widthCells: z.number().int().min(5, "Минимум 5 клеток").max(100, "Максимум 100"),
  heightCells: z.number().int().min(5, "Минимум 5 клеток").max(100, "Максимум 100"),
  gridPx: z.number().int().min(24, "От 24 px").max(200, "До 200 px"),
  gridOffsetX: z.number().int().min(-200).max(200).optional(),
  gridOffsetY: z.number().int().min(-200).max(200).optional(),
  gridOpacity: z.number().int().min(0).max(100).optional(),
  backgroundUrl: SafeImageUrlSchema.nullable().optional(),
  setActive: z.boolean().optional(),
});

export const SceneIdSchema = z.object({
  sceneId: UuidSchema,
});

export const SceneFogSchema = z.object({
  sceneId: UuidSchema,
  mode: z.enum(["add", "remove", "clear", "fill"]),
  cells: z.array(CellCoordSchema).max(2500).optional(),
});

const coordinate = z.number().finite().min(-500).max(500);
const TemplateDraftSchema = AreaConfigSchema.extend({
  x1: coordinate, y1: coordinate, x2: coordinate, y2: coordinate, color: HexColorSchema,
});

export const AreaCastSchema = SpellCastSchema.omit({ targetId: true }).extend({
  sceneId: UuidSchema,
  placement: z.union([
    z.object({ templateId: UuidSchema }).strict(),
    z.object({ template: TemplateDraftSchema }).strict(),
  ]),
}).strict();

export const TemplateChangeSchema = z.discriminatedUnion("action", [
  SceneIdSchema.extend({
    action: z.literal("add"),
    template: TemplateDraftSchema,
  }),
  SceneIdSchema.extend({
    action: z.literal("remove"),
    ids: z.array(UuidSchema).min(1).max(64),
  }),
]);

export const TokenCreateSchema = z.object({
  sceneId: UuidSchema,
  actorId: UuidSchema.nullable().optional(),
  name: z.string().trim().min(1, "Имя обязательно").max(60),
  x: z.number().int().min(0).max(99),
  y: z.number().int().min(0).max(99),
  sizeCells: z.number().int().min(1).max(4).optional(),
  hpCurrent: z.number().int().min(0).max(9999).nullable().optional(),
  hpMax: z.number().int().min(1).max(9999).nullable().optional(),
  color: HexColorSchema.optional(),
  imageUrl: SafeImageUrlSchema.nullable().optional(),
  isHidden: z.boolean().optional(),
});

export const TokenMoveSchema = z.object({
  tokenId: UuidSchema,
  x: z.number().int().min(0).max(99),
  y: z.number().int().min(0).max(99),
});

export const TokenUpdateSchema = z.object({
  tokenId: UuidSchema,
  name: z.string().trim().min(1).max(60).optional(),
  sizeCells: z.number().int().min(1).max(4).optional(),
  color: HexColorSchema.optional(),
  isHidden: z.boolean().optional(),
  imageUrl: SafeImageUrlSchema.nullable().optional(),
  hpCurrent: z.number().int().min(0).max(9999).nullable().optional(),
  hpMax: z.number().int().min(1).max(9999).nullable().optional(),
});

export const TokenIdSchema = z.object({
  tokenId: UuidSchema,
});

export const MapPingSchema = z.object({
  sceneId: UuidSchema,
  xCells: z.number().finite().min(0).max(100),
  yCells: z.number().finite().min(0).max(100),
});

export const TokenLinkCombatantSchema = z.object({
  tokenId: UuidSchema,
  combatantId: UuidSchema.nullable(),
});

export const TokenToCombatSchema = z.object({
  tokenId: UuidSchema,
  initiativeMode: z.enum(["roll", "manual"]),
  initiative: z.number().int().min(-20).max(100).optional(),
  kind: z.enum(["pc", "npc", "monster"]).optional(),
});
