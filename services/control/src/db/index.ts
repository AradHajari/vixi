import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import * as schema from "./schema";

export type Db = PostgresJsDatabase<typeof schema>;
export { schema };

export interface ConnectDbOpts {
  max?: number;
  idleTimeoutSec?: number;
  maxLifetimeSec?: number;
  connectTimeoutSec?: number;
  statementTimeoutMs?: number;
}

export function buildPoolOptions(opts: ConnectDbOpts = {}) {
  const statementTimeoutMs = opts.statementTimeoutMs ?? 15_000;
  return {
    max: opts.max ?? 25,
    idle_timeout: opts.idleTimeoutSec ?? 30,
    max_lifetime: opts.maxLifetimeSec ?? 1800,
    connect_timeout: opts.connectTimeoutSec ?? 10,
    ...(statementTimeoutMs > 0 ? { connection: { statement_timeout: statementTimeoutMs } } : {}),
    onnotice: () => {},
  };
}

export function connectDb(url: string, opts: ConnectDbOpts = {}) {
  const sql = postgres(url, buildPoolOptions(opts));
  const db = drizzle(sql, { schema });
  return { sql, db };
}

/** Locates the committed drizzle SQL folder in dev (src/db → ../../drizzle) and in the bundle (dist → ../drizzle). */
export function migrationsDir(override?: string): string {
  if (override) return override;
  const here = dirname(fileURLToPath(import.meta.url));
  for (const c of [resolve(here, "../../drizzle"), resolve(here, "../drizzle"), resolve(process.cwd(), "drizzle")]) {
    if (existsSync(resolve(c, "meta/_journal.json"))) return c;
  }
  throw new Error("drizzle migrations folder not found");
}

export async function runMigrations(db: Db, dir?: string) {
  await migrate(db, { migrationsFolder: migrationsDir(dir) });
}
