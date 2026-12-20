import { readFile } from "node:fs/promises";
import path from "node:path";
import { pool } from "./pool";

async function migrate() {
  const schemaPath = path.join(process.cwd(), "src", "db", "schema.sql");
  const sql = await readFile(schemaPath, "utf8");
  await pool.query(sql);
  console.log("Миграция применена");
}

migrate()
  .catch((err) => {
    console.error("Ошибка миграции:", err);
    process.exitCode = 1;
  })
  .finally(() => pool.end());