import { migrate } from "drizzle-orm/node-postgres/migrator";
import path from "node:path";
import { closeDb, getDb } from "@/db";
import { logger } from "@/lib/logger";
import { seedClients } from "./seed";

/** One-shot: apply SQL migrations and seed the first-party OIDC clients. Run before web and worker. */
async function main(): Promise<void> {
  const folder = process.env.VIXI_MIGRATIONS_DIR ?? path.resolve(process.cwd(), "drizzle");
  const db = getDb();
  await migrate(db, { migrationsFolder: folder });
  logger.info({ folder }, "migrate: schema up to date");
  const agentsOrigin = process.env.VIXI_AGENTS_ORIGIN;
  const baseUrl = process.env.VIXI_BASE_URL;
  if (!agentsOrigin || !baseUrl) throw new Error("VIXI_AGENTS_ORIGIN and VIXI_BASE_URL must be set");
  await seedClients(db, { agentsOrigin, baseUrl });
  logger.info("migrate: OIDC clients vixi-agent, vixi-desktop and vixi-mobile seeded");
  await closeDb();
}

main().catch((err: unknown) => {
  logger.fatal({ err }, "migrate failed");
  process.exit(1);
});
