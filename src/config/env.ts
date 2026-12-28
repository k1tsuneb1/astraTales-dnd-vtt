// Автоматически читает файл .env в process.env ещё до запуска остального кода.
// Любой файл, который импортирует pool.ts или env.ts, получит уже загруженные переменные.
import "dotenv/config";
import { z } from "zod";

// Проверяем переменные окружения на старте: если в .env забыли DATABASE_URL
// или указали кривой порт — сервер сразу остановится с понятной ошибкой.
const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  // z.coerce.number() превращает строку "3000" из .env в число 3000
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DATABASE_URL: z
    .string()
    .trim()
    .min(1, "DATABASE_URL обязателен")
    .refine(
      (val) => val.startsWith("postgres://") || val.startsWith("postgresql://"),
      "DATABASE_URL должен начинаться с postgres:// или postgresql://"
    ),
  SESSION_COOKIE_NAME: z.string().regex(/^[A-Za-z0-9_]{1,48}$/).default("astra_session"),
  CORS_ORIGIN: z.string().trim().min(1).default("http://localhost:5173"),
});

const parsed = EnvSchema.safeParse(process.env);
if (!parsed.success) {
  // Используем .issues (а не .errors), чтобы код работал и на Zod v3, и на Zod v4
  const details = parsed.error.issues
    .map((issue) => `  - ${issue.path.join(".") || "env"}: ${issue.message}`)
    .join("\n");
  throw new Error(`Ошибка конфигурации .env:\n${details}`);
}

export const env = {
  ...parsed.data,
  // Превращаем "http://a, http://b" в массив origin для настроек CORS в Socket.IO
  corsOrigins: parsed.data.CORS_ORIGIN.split(",")
    .map((origin) => origin.trim())
    .filter(Boolean),
};
