import pg from "pg";
// Импорт env гарантирует, что .env уже прочитан и проверен
import { env } from "../config/env";

const { Pool } = pg;

export const pool = new Pool({
  connectionString: env.DATABASE_URL,
});