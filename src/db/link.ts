import { pool } from "./pool";
import { UuidSchema } from "../server/schemas";

async function main() {
  const [userId, name] = process.argv.slice(2);
  if (!userId && !name) {
    const result = await pool.query(
      `SELECT u.id, c.name AS campaign, c.created_at, u.name, u.role
       FROM users u JOIN campaigns c ON c.id = u.campaign_id
       WHERE u.account_id IS NULL ORDER BY c.created_at DESC, u.role`
    );
    console.table(result.rows);
    return;
  }
  if (!name || !UuidSchema.safeParse(userId).success) {
    throw new Error("npm run db:link -- <ID участника> <логин>");
  }
  const result = await pool.query(
    `UPDATE users u SET account_id = a.id, name = a.name FROM accounts a
     WHERE u.id = $1 AND u.account_id IS NULL AND lower(a.name) = lower($2)
     RETURNING u.role, u.name`,
    [userId, name]
  );
  if (!result.rowCount) throw new Error("Нет свободной роли или аккаунт не найден");
  console.log("Роль привязана", result.rows[0]);
}

main().catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
}).finally(() => pool.end());
