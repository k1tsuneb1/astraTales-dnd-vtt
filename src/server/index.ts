import Fastify from "fastify";
import { Server } from "socket.io";
import { pool } from "../db/pool";
import { roll } from "../engine/dice";
import type {
  ClientToServerEvents,
  CombatLogEntry,
  ServerToClientEvents,
  SessionUser,
  SocketData,
} from "../types/events";
import {
  campaignRoom,
  gmRoom,
  registerCombatHandlers,
  sendCombatStateToSocket,
} from "./combat";


// Формат «сырой» строки из SQL-запроса (snake_case, как в Postgres)
type LogRow = {
  id: string;
  event_type: string;
  is_secret: boolean;
  user_id: string | null;
  user_name: string | null;
  payload: CombatLogEntry["payload"];
  created_at: Date;
};

// Переводим строку БД в формат для клиента (camelCase + ISO-дата)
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

// Регулярка для базовой проверки UUID (чтобы кривой id от клиента не вызвал ошибку синтаксиса в Postgres)
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Fastify обслуживает обычные HTTP-запросы
const app = Fastify({ logger: true });

// Socket.IO крепится к встроенному HTTP-серверу Fastify (app.server) и сам перехватывает /socket.io/.
// 4 дженерика дают строгую типизацию: от клиента, к клиенту, межсерверные события (пусто), socket.data.
const io = new Server<
  ClientToServerEvents,
  ServerToClientEvents,
  Record<string, never>,
  SocketData
>(app.server, {
  // На этапе разработки пускаем запросы с любого адреса (позже ограничим доменом фронтенда)
  cors: { origin: "*" },
});

// Проверка здоровья сервиса и базы
app.get("/health", async () => {
  await pool.query("SELECT 1");
  return { ok: true };
});

// Временная dev-ручка: создаёт тестовую кампанию с Мастером и Игроком,
// чтобы проверять права до написания полноценной авторизации.
app.post("/api/dev/setup", async () => {
  // Берём одно выделенное соединение из пула, чтобы транзакция работала корректно
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const campaignRes = await client.query<{ id: string }>(
      "INSERT INTO campaigns (name) VALUES ($1) RETURNING id",
      ["Dev-кампания AstraTales"]
    );
    const campaignId = campaignRes.rows[0].id;

    const gmRes = await client.query<{ id: string; name: string }>(
      "INSERT INTO users (campaign_id, name, role) VALUES ($1, $2, 'gm') RETURNING id, name",
      [campaignId, "Мастер"]
    );
    const playerRes = await client.query<{ id: string; name: string }>(
      "INSERT INTO users (campaign_id, name, role) VALUES ($1, $2, 'player') RETURNING id, name",
      [campaignId, "Игрок"]
    );

    await client.query("COMMIT");

    return {
      campaignId,
      gm: { ...gmRes.rows[0], role: "gm" as const },
      player: { ...playerRes.rows[0], role: "player" as const },
    };
  } catch (err) {
    // Если упал любой из запросов — откатываем все три вставки
    await client.query("ROLLBACK");
    throw err;
  } finally {
    // Обязательно возвращаем соединение в пул, иначе сервер исчерпает лимит подключений
    client.release();
  }
});

// Middleware Socket.IO: выполняется ОДИН раз перед допуском клиента к соединению
io.use(async (socket, next) => {
  try {
    const rawUserId = socket.handshake.auth?.userId;
    if (typeof rawUserId !== "string" || !UUID_RE.test(rawUserId)) {
      return next(new Error("Нужен корректный auth.userId"));
    }

    // Роль ВСЕГДА достаём из БД — клиент может подделать всё что угодно в auth
    const res = await pool.query<{
      id: string;
      campaign_id: string;
      name: string;
      role: "gm" | "player";
    }>(
      "SELECT id, campaign_id, name, role FROM users WHERE id = $1",
      [rawUserId]
    );

    const row = res.rows[0];
    if (!row) {
      return next(new Error("Пользователь не найден"));
    }

    // Сохраняем проверенные данные внутри сокета
    socket.data.user = {
      id: row.id,
      campaignId: row.campaign_id,
      name: row.name,
      role: row.role,
    };

    next(); // Вызов без аргумента = пускаем клиента дальше
  } catch (err) {
    next(err instanceof Error ? err : new Error("Ошибка авторизации"));
  }
});

// Срабатывает на каждое успешное подключение клиента
io.on("connection", (socket) => {
  const user: SessionUser = socket.data.user;

  void socket.join(campaignRoom(user.campaignId));
  if (user.role === "gm") {
    void socket.join(gmRoom(user.campaignId));
  }

  app.log.info({ user: user.name, role: user.role }, "Сокет подключился");

  // Регистрируем обработчики трекера СРАЗУ при подключении (снаружи roll:create),
  // иначе combat:add не существует, пока кто-то не сделает первый бросок
  registerCombatHandlers(io, socket, user);

  // Обработчик бросков стоит рядом с registerCombatHandlers, а не оборачивает его
  socket.on("roll:create", async (input, callback) => {
    const ack = typeof callback === "function" ? callback : () => {};

    try {
      const label =
        typeof input?.label === "string" && input.label.trim()
          ? input.label.trim()
          : "Бросок";

      // Скрытый бросок разрешён только мастеру
      const isSecret = user.role === "gm" && input?.isSecret === true;
      const result = roll(String(input?.expression ?? ""));
      const payload = { label, result };

      const insertRes = await pool.query<{ id: string; created_at: Date }>(
        `INSERT INTO combat_log (campaign_id, user_id, event_type, is_secret, payload)
         VALUES ($1, $2, 'roll', $3, $4::jsonb)
         RETURNING id, created_at`,
        [user.campaignId, user.id, isSecret, JSON.stringify(payload)]
      );

      const saved = insertRes.rows[0];
      const entry: CombatLogEntry = {
        id: saved.id,
        eventType: "roll",
        isSecret,
        userId: user.id,
        userName: user.name,
        payload,
        createdAt: saved.created_at.toISOString(),
      };

      // Секретные броски улетают только в комнату GM
      const target = isSecret
        ? gmRoom(user.campaignId)
        : campaignRoom(user.campaignId);
      io.to(target).emit("log:new", entry);

      ack({ ok: true, entry });
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Не удалось выполнить бросок";
      ack({ ok: false, error: message });
    }
  });

  socket.on("disconnect", (reason) => {
    app.log.info({ user: user.name, reason }, "Сокет отключился");
  });

  // Подгружаем историю и состояние боя при входе/обновлении вкладки
  void (async () => {
    try {
      const historyRes = await pool.query<LogRow>(
        `SELECT l.id, l.event_type, l.is_secret, l.user_id,
                u.name AS user_name, l.payload, l.created_at
         FROM combat_log l
         LEFT JOIN users u ON u.id = l.user_id
         WHERE l.campaign_id = $1
           AND ($2::boolean OR l.is_secret = false)
         ORDER BY l.created_at DESC
         LIMIT 50`,
        [user.campaignId, user.role === "gm"]
      );

      socket.emit("log:history", historyRes.rows.reverse().map(toLogEntry));
      // Должно быть внутри try, иначе при нормальной работе трекер при F5 оставался бы пустым
      await sendCombatStateToSocket(socket, user);
    } catch (err) {
      app.log.error(err, "Не удалось загрузить историю журнала");
    }
  })();
});

// Корректно закрываем соединения по Ctrl+C (SIGINT) или остановке контейнера (SIGTERM)
async function shutdown() {
  io.close();
  await app.close();
  await pool.end();
  process.exit(0);
}

process.on("SIGINT", () => {
  void shutdown();
});
process.on("SIGTERM", () => {
  void shutdown();
});

const PORT = Number(process.env.PORT ?? 3000);

// host: "0.0.0.0" позволяет стучаться к серверу внутри WSL2 из браузера Windows
app.listen({ port: PORT, host: "0.0.0.0" }).catch((err) => {
  app.log.error(err);
  process.exit(1);
});