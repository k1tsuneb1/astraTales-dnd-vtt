import pg from "pg";

const { Pool } = pg;

export const pool = new Pool({
  connectionString:
    process.env.DATABASE_URL ??
    "postgresql://vtt:vtt_dev_pass@localhost:5432/dnd_vtt",
});