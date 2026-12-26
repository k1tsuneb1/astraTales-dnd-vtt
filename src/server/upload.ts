import type { FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pool } from "../db/pool";

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 МБ
const UPLOAD_DIR = path.resolve(process.cwd(), "uploads");
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_FILE_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|webp|gif)$/i;

// Строгий белый список для автосохранения аватаров при импорте (защита от SSRF)
const ALLOWED_REMOTE_HOSTS = new Set(["hotbox.longstoryshort.app"]);

type DetectedImage = {
  ext: "png" | "jpg" | "webp" | "gif";
  mime: string;
};

const EXT_TO_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
};

function detectImageType(buf: Buffer): DetectedImage | null {
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return { ext: "png", mime: "image/png" };
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { ext: "jpg", mime: "image/jpeg" };
  }
  if (buf.length >= 6) {
    const header = buf.toString("ascii", 0, 6);
    if (header === "GIF87a" || header === "GIF89a") {
      return { ext: "gif", mime: "image/gif" };
    }
  }
  if (
    buf.length >= 12 &&
    buf.toString("ascii", 0, 4) === "RIFF" &&
    buf.toString("ascii", 8, 12) === "WEBP"
  ) {
    return { ext: "webp", mime: "image/webp" };
  }
  return null;
}

async function requireUser(userIdHeader: unknown): Promise<{ id: string } | null> {
  const userId = typeof userIdHeader === "string" ? userIdHeader.trim() : "";
  if (!UUID_RE.test(userId)) return null;
  const res = await pool.query<{ id: string }>(
    "SELECT id FROM users WHERE id = $1",
    [userId]
  );
  return res.rows[0] ?? null;
}

async function saveImageBuffer(buf: Buffer): Promise<string> {
  if (buf.length === 0) {
    throw new Error("Пустой файл");
  }
  if (buf.length > MAX_UPLOAD_BYTES) {
    throw new Error("Файл превышает лимит 10 МБ");
  }
  const detected = detectImageType(buf);
  if (!detected) {
    throw new Error("Поддерживаются только изображения PNG, JPEG, WEBP и GIF");
  }

  await mkdir(UPLOAD_DIR, { recursive: true });
  const filename = `${randomUUID()}.${detected.ext}`;
  await writeFile(path.join(UPLOAD_DIR, filename), buf);
  return `/uploads/${filename}`;
}

async function readResponseWithLimit(
  response: Response,
  maxBytes: number
): Promise<Buffer> {
  const declaredLen = Number(response.headers.get("content-length"));
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    throw new Error("Файл превышает лимит 10 МБ");
  }

  if (!response.body) {
    const buf = Buffer.from(await response.arrayBuffer());
    if (buf.length > maxBytes) throw new Error("Файл превышает лимит 10 МБ");
    return buf;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error("Файл превышает лимит 10 МБ");
    }
    chunks.push(value);
  }

  return Buffer.concat(chunks, total);
}

export function registerUploadRoutes(app: FastifyInstance): void {
  // Принимаем сырое тело для изображений (включая octet-stream, если браузер не заполнил file.type)
  app.addContentTypeParser(
    [
      "image/png",
      "image/jpeg",
      "image/webp",
      "image/gif",
      "application/octet-stream",
    ],
    { parseAs: "buffer", bodyLimit: MAX_UPLOAD_BYTES },
    (_req, body, done) => {
      done(null, body);
    }
  );

  // Загрузка изображения с диска
  app.post(
    "/api/upload",
    { bodyLimit: MAX_UPLOAD_BYTES },
    async (req, reply) => {
      const user = await requireUser(req.headers["x-user-id"]);
      if (!user) {
        return reply
          .code(401)
          .send({ ok: false, error: "Необходима авторизация" });
      }
      if (!Buffer.isBuffer(req.body)) {
        return reply
          .code(400)
          .send({ ok: false, error: "Ожидалось бинарное содержимое файла" });
      }

      try {
        const url = await saveImageBuffer(req.body);
        return { ok: true, url };
      } catch (err) {
        return reply.code(400).send({
          ok: false,
          error: err instanceof Error ? err.message : "Ошибка сохранения файла",
        });
      }
    }
  );

  // Скачивание и локальное сохранение аватара из Long Story Short
  app.post<{ Body: { url?: unknown } }>(
    "/api/upload/from-url",
    async (req, reply) => {
      const user = await requireUser(req.headers["x-user-id"]);
      if (!user) {
        return reply
          .code(401)
          .send({ ok: false, error: "Необходима авторизация" });
      }

      const rawUrl = typeof req.body?.url === "string" ? req.body.url.trim() : "";
      let parsed: URL;
      try {
        parsed = new URL(rawUrl);
      } catch {
        return reply
          .code(400)
          .send({ ok: false, error: "Некорректный URL изображения" });
      }

      if (
        (parsed.protocol !== "https:" && parsed.protocol !== "http:") ||
        !ALLOWED_REMOTE_HOSTS.has(parsed.hostname.toLowerCase())
      ) {
        return reply
          .code(400)
          .send({ ok: false, error: "Домен не входит в список разрешённых" });
      }

      try {
        const response = await fetch(parsed.toString(), {
          redirect: "error",
          signal: AbortSignal.timeout(8000),
        });
        if (!response.ok) {
          throw new Error(`Сервер вернул статус ${response.status}`);
        }
        const buf = await readResponseWithLimit(response, MAX_UPLOAD_BYTES);
        const url = await saveImageBuffer(buf);
        return { ok: true, url };
      } catch (err) {
        return reply.code(400).send({
          ok: false,
          error:
            err instanceof Error
              ? err.message
              : "Не удалось скачать изображение",
        });
      }
    }
  );

  // Раздача загруженных файлов со строгой проверкой имени файла
  app.get<{ Params: { filename: string } }>(
    "/uploads/:filename",
    async (req, reply) => {
      const filename = req.params.filename;
      if (!SAFE_FILE_RE.test(filename)) {
        return reply.code(400).send({ error: "Некорректное имя файла" });
      }

      const fullPath = path.join(UPLOAD_DIR, filename);
      if (path.dirname(fullPath) !== UPLOAD_DIR) {
        return reply.code(400).send({ error: "Некорректный путь" });
      }

      const ext = filename.split(".").pop()?.toLowerCase() ?? "";
      const mime = EXT_TO_MIME[ext] ?? "application/octet-stream";

      try {
        const buf = await readFile(fullPath);
        return reply
          .header("Content-Type", mime)
          .header("Cache-Control", "public, max-age=31536000, immutable")
          .header("X-Content-Type-Options", "nosniff")
          .send(buf);
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
          return reply.code(404).send({ error: "Файл не найден" });
        }
        throw err;
      }
    }
  );
}