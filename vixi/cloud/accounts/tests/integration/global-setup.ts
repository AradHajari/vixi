import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";

/**
 * Integration tests run against a real Postgres 16 named by TEST_DATABASE_URL (for example the
 * `vixi-test-pg` container in tests/README). The schema is rebuilt from the migrations each run.
 */
export default async function setup(): Promise<void> {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error("Set TEST_DATABASE_URL to a disposable Postgres 16 database to run integration tests");
  process.env.DATABASE_URL = url;
  const pool = new Pool({ connectionString: url, max: 2 });
  try {
    await pool.query("drop schema if exists public cascade; drop schema if exists drizzle cascade; drop schema if exists pgboss cascade; create schema public;");
    await migrate(drizzle(pool), { migrationsFolder: "./drizzle" });
  } finally {
    await pool.end();
  }
}
