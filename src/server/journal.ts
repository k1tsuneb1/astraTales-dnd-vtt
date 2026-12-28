import type { Server, Socket } from "socket.io";
import { pool } from "../db/pool";
import type { UserRole } from "../types/dnd";
import {
  LOG_PAGE_SIZE,
  type ClientToServerEvents, type CombatLogEntry, type LogPage, type LogPageRequest,
  type ServerToClientEvents, type SessionUser, type SocketData,
} from "../types/events";
import { campaignRoom } from "./combat";
import { ChatSendSchema, LogPageSchema, parseInput } from "./schemas";

type TypedServer = Server<ClientToServerEvents, ServerToClientEvents, Record<string, never>, SocketData>;
type TypedSocket = Socket<ClientToServerEvents, ServerToClientEvents, Record<string, never>, SocketData>;

type LogRow = {
  id: string;
  event_type: string;
  is_secret: boolean;
  user_id: string | null;
  user_name: string | null;
  payload: CombatLogEntry["payload"];
  created_at: Date;
};

function toLogEntry(row: LogRow): CombatLogEntry {
  return {
    id: row.id,
    eventType: row.event_type,
    isSecret: row.is_secret,
    userId: row.user_id,
    userName: row.user_name,
    payload: row.payload,
    createdAt: row.created_at.toISOString(),
  };
}

// Скрываем AC монстров и NPC от игроков в журнале (результат hit/miss/crit/fumble оставляем)
export function sanitizeLogEntryForRole(
  entry: CombatLogEntry,
  role: UserRole
): CombatLogEntry {
  if (role === "gm") return entry;
  const spell = entry.payload.spell;
  if (spell?.hideCheck) {
    return { ...entry, payload: { ...entry.payload, spell: { ...spell, check: undefined } } };
  }
  const check = entry.payload.attackCheck;
  if (!check || check.targetKind === "pc" || check.targetAc === null) {
    return entry;
  }
  return {
    ...entry,
    payload: {
      ...entry.payload,
      attackCheck: { ...check, targetAc: null },
    },
  };
}


// В локальных БД с LC_CTYPE=C lower() сам по себе не приводит кириллицу к нижнему регистру.
export async function readLogPage(user: SessionUser, input: LogPageRequest): Promise<LogPage> {
  const result = await pool.query<LogRow>(
    `SELECT l.id, l.event_type, l.is_secret, l.user_id,
            u.name AS user_name, l.payload, l.created_at
     FROM combat_log l
     LEFT JOIN users u ON u.id = l.user_id
     WHERE l.campaign_id = $1 AND ($2::bigint IS NULL OR l.id < $2)
       AND CASE WHEN l.event_type = 'whisper'
           THEN (l.user_id = $3 OR l.recipient_id = $3)
           ELSE (NOT l.is_secret OR $4::boolean) END
       AND CASE $5::text
         WHEN 'all' THEN true
         WHEN 'chat' THEN l.event_type IN ('chat', 'whisper')
         WHEN 'combat' THEN l.event_type NOT IN ('chat', 'whisper', 'roll')
         ELSE l.event_type = $5 END
       AND ($6::text = '' OR strpos(lower(translate(concat_ws(chr(10),
         u.name, l.payload->>'label', l.payload->>'recipientName',
         l.payload#>>'{result,expression}', l.payload#>>'{attackCheck,targetName}',
         l.payload#>>'{damageMeta,targetName}'),
         'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ',
         'абвгдеёжзийклмнопрстуфхцчшщъыьэюя')), $6) > 0)
     ORDER BY l.id DESC LIMIT $7`,
    [user.campaignId, input.before ?? null, user.id, user.role === "gm",
      input.filter, input.query.toLowerCase(), LOG_PAGE_SIZE + 1]
  );
  return {
    entries: result.rows.slice(0, LOG_PAGE_SIZE).reverse()
      .map(row => sanitizeLogEntryForRole(toLogEntry(row), user.role)),
    hasMore: result.rows.length > LOG_PAGE_SIZE,
  };
}

const memberRoom = (id: string) => `member:${id.toLowerCase()}`;

export function registerJournalHandlers(io: TypedServer, socket: TypedSocket, user: SessionUser) {
  void socket.join(memberRoom(user.id));
  socket.on("log:page", async (input, callback) => {
    if (typeof callback !== "function") return;
    try {
      const page = await readLogPage(user, parseInput(LogPageSchema, input));
      callback({ ok: true, ...page });
    } catch {
      callback({ ok: false, error: "Не удалось загрузить журнал" });
    }
  });

  socket.on("chat:send", async (input, callback) => {
    const ack = typeof callback === "function" ? callback : () => {};
    try {
      const { text, recipientId } = parseInput(ChatSendSchema, input);
      // Проверка получателя и запись выполняются одним запросом.
      const res = await pool.query<LogRow>(
        `INSERT INTO combat_log (campaign_id, user_id, event_type, is_secret, recipient_id, payload)
         SELECT $1, $2, CASE WHEN r.id IS NULL THEN 'chat' ELSE 'whisper' END,
                r.id IS NOT NULL, r.id,
                jsonb_strip_nulls(jsonb_build_object('label', $3::text, 'recipientName', r.name))
         FROM (SELECT $4::uuid AS recipient) p
         LEFT JOIN users r ON r.id = p.recipient AND r.campaign_id = $1
              AND r.id <> $2 AND r.account_id IS NOT NULL
         WHERE p.recipient IS NULL OR r.id IS NOT NULL
         RETURNING id, event_type, is_secret, user_id, payload, created_at, $5::text AS user_name`,
        [user.campaignId, user.id, text, recipientId, user.name]
      );
      if (!res.rows[0]) return ack({ ok: false, error: "Получатель недоступен" });
      const entry = toLogEntry(res.rows[0]);
      const target = recipientId
        ? io.to(memberRoom(user.id)).to(memberRoom(recipientId))
        : io.to(campaignRoom(user.campaignId));
      target.emit("log:new", entry);
      ack({ ok: true });
    } catch {
      ack({ ok: false, error: "Не удалось отправить сообщение" });
    }
  });
}
