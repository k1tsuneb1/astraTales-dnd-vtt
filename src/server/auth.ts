import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { env } from "../config/env";
import { pool } from "../db/pool";
import type { Campaign, SessionUser } from "../types/events";
import { UuidSchema } from "./schemas";

const credentials = z.object({
  name: z.string().trim().normalize().min(2).max(32).regex(/^[\p{L}\p{N}_. -]+$/u),
  password: z.string().min(10).max(256),
});
const campaignName = z.object({ name: z.string().trim().min(1).max(80) });
const invite = z.object({ code: z.string().trim().regex(/^[a-f0-9]{64}$/) });
const cookieName = env.SESSION_COOKIE_NAME;
const lifetime = 7 * 24 * 3600;

function digest(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

function passwordKey(password: string, salt: string) {
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, 64, { N: 131072, r: 8, p: 1, maxmem: 160 * 1024 ** 2 },
      (err, key) => err ? reject(err) : resolve(key));
  });
}

function setSession(reply: FastifyReply, token: string) {
  const secure = env.NODE_ENV === "production" ? "; Secure" : "";
  reply.header("Set-Cookie",
    `${cookieName}=${token}; Max-Age=${token ? lifetime : 0}; Path=/; HttpOnly; SameSite=Lax${secure}`);
}

export async function getSession(cookie?: string) {
  const token = cookie?.split(";").map(v => v.trim())
    .find(v => v.startsWith(cookieName + "="))?.slice(cookieName.length + 1);
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
  const result = await pool.query<{
    id: string; name: string; token_hash: string; expires_at: Date;
  }>(
    `SELECT a.id, a.name, s.token_hash, s.expires_at
     FROM sessions s JOIN accounts a ON a.id = s.account_id
     WHERE s.token_hash = $1 AND s.expires_at > now()`,
    [digest(token)]
  );
  return result.rows[0] ?? null;
}

type Account = { id: string; name: string };

export async function members(campaignId: string) {
  const result = await pool.query<SessionUser>(
    `SELECT id, campaign_id AS "campaignId", name, role FROM users
     WHERE campaign_id = $1 AND account_id IS NOT NULL ORDER BY role, name`,
    [campaignId]
  );
  return result.rows;
}

async function lobby(account: Account) {
  const result = await pool.query<Campaign>(
    `SELECT u.id, u.name, u.role, u.campaign_id AS "campaignId", c.name AS "campaignName"
     FROM users u JOIN campaigns c ON c.id = u.campaign_id
     WHERE u.account_id = $1 ORDER BY c.created_at DESC`,
    [account.id]
  );
  return { name: account.name, campaigns: result.rows };
}

export function registerAuthRoutes(
  app: FastifyInstance,
  disconnect: (hash: string) => void,
  membersChanged: (id: string, list: SessionUser[]) => void
) {
  app.addHook("onRequest", async (req, reply) => {
    if (!req.url.startsWith("/api/")) return;
    reply.header("Cache-Control", "no-store");
    if (req.method !== "GET" && req.headers.origin &&
        !env.corsOrigins.includes(req.headers.origin)) {
      return reply.code(403).send({ error: "Адрес клиента не разрешён в CORS_ORIGIN" });
    }
  });

  // Ограничиваем число одновременных вычислений scrypt и частоту входов.
  const attempts = new Map<string, number>();
  const reset = setInterval(() => attempts.clear(), 60_000);
  reset.unref();
  app.addHook("onClose", async () => { clearInterval(reset); });
  let active = 0;
  for (const mode of ["register", "login"]) {
    app.post(`/api/${mode}`, { bodyLimit: 4096 }, async (req, reply) => {
      const parsed = credentials.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({
        error: "Логин от 2 до 32 символов (буквы, цифры, пробел, точка, дефис или _), пароль от 10 до 256",
      });
      const count = (attempts.get(req.ip) ?? 0) + 1;
      attempts.set(req.ip, count);
      if (count > 30 || active >= 3) {
        return reply.code(429).send({ error: "Слишком много попыток. Попробуй через минуту" });
      }
      active++;
      try {
        const { name, password } = parsed.data;
        let account: Account | undefined;
        if (mode === "register") {
          const salt = randomBytes(16).toString("hex");
          const key = await passwordKey(password, salt);
          const created = await pool.query<Account>(
            `INSERT INTO accounts (name, password_hash) VALUES ($1, $2)
             ON CONFLICT DO NOTHING RETURNING id, name`,
            [name, salt + ":" + key.toString("hex")]
          );
          account = created.rows[0];
          if (!account) return reply.code(409).send({ error: "Логин уже занят" });
        } else {
          const found = await pool.query<Account & { password_hash: string }>(
            "SELECT id, name, password_hash FROM accounts WHERE lower(name) = lower($1)", [name]
          );
          const row = found.rows[0];
          const [salt, hash] = row?.password_hash.split(":") ?? ["missing", ""];
          const key = await passwordKey(password, salt);
          if (!row || !timingSafeEqual(key, Buffer.from(hash, "hex"))) {
            return reply.code(401).send({ error: "Неверный логин или пароль" });
          }
          account = row;
        }
        const previous = await getSession(req.headers.cookie);
        const token = randomBytes(32).toString("hex");
        await pool.query("DELETE FROM sessions WHERE expires_at <= now() OR token_hash = $1",
          [previous?.token_hash ?? null]);
        if (previous) disconnect(previous.token_hash);
        await pool.query(
          "INSERT INTO sessions VALUES ($1, $2, now() + $3 * interval '1 second')",
          [digest(token), account.id, lifetime]
        );
        setSession(reply, token);
        return lobby(account);
      } finally {
        active--;
      }
    });
  }

  app.post("/api/logout", async (req, reply) => {
    const session = await getSession(req.headers.cookie);
    if (session) {
      await pool.query("DELETE FROM sessions WHERE token_hash = $1", [session.token_hash]);
      disconnect(session.token_hash);
    }
    setSession(reply, "");
    return { ok: true };
  });

  function authenticated(fn: (a: Account, req: FastifyRequest, reply: FastifyReply) => Promise<unknown>) {
    return async (req: FastifyRequest, reply: FastifyReply) => {
      const account = await getSession(req.headers.cookie);
      if (!account) return reply.code(401).send({ error: "Войди в аккаунт" });
      return fn(account, req, reply);
    };
  }

  app.get("/api/session", authenticated(lobby));
  app.post("/api/campaigns", authenticated(async (account, req, reply) => {
    const parsed = campaignName.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "Введи название до 80 символов" });
    await pool.query(
      `WITH created AS (INSERT INTO campaigns (name) VALUES ($1) RETURNING id)
       INSERT INTO users (campaign_id, account_id, name, role)
       SELECT id, $2, $3, 'gm' FROM created`,
      [parsed.data.name, account.id, account.name]
    );
    return lobby(account);
  }));

  app.post("/api/invites", authenticated(async (account, req, reply) => {
    const parsed = z.object({ campaignId: UuidSchema }).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "Укажи кампанию" });
    const code = randomBytes(32).toString("hex");
    await pool.query("DELETE FROM campaign_invites WHERE expires_at <= now()");
    const created = await pool.query(
      `INSERT INTO campaign_invites (token_hash, campaign_id, expires_at)
       SELECT $1, campaign_id, now() + interval '24 hours' FROM users
       WHERE campaign_id = $2 AND account_id = $3 AND role = 'gm'`,
      [digest(code), parsed.data.campaignId, account.id]
    );
    if (!created.rowCount) return reply.code(403).send({ error: "Только мастер приглашает игроков" });
    return { code };
  }));

  app.post("/api/join", authenticated(async (account, req, reply) => {
    const parsed = invite.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "Некорректное приглашение" });
    const result = await pool.query<{ campaign_id: string }>(
      `WITH claimed AS (
         DELETE FROM campaign_invites i WHERE token_hash = $1 AND expires_at > now()
         AND NOT EXISTS (SELECT 1 FROM users WHERE campaign_id = i.campaign_id AND account_id = $2)
         RETURNING campaign_id
       )
       INSERT INTO users (campaign_id, account_id, name, role)
       SELECT campaign_id, $2, $3, 'player' FROM claimed
       ON CONFLICT DO NOTHING RETURNING campaign_id`,
      [digest(parsed.data.code), account.id, account.name]
    );
    const joined = result.rows[0];
    if (!joined) return reply.code(409).send({
      error: "Приглашение недействительно или ты уже в кампании",
    });
    membersChanged(joined.campaign_id, await members(joined.campaign_id));
    return lobby(account);
  }));
}
