-- Leftovers of an old 0057 that only ever reached staging: columns no code reads, and a status default that drifted from
-- schema.ts ('provisioning'). IF EXISTS everywhere: a no-op on prod and on a fresh database. Nothing selects these
-- columns (drizzle names its columns), so a control still running the previous build is unaffected.
ALTER TABLE "instances" DROP COLUMN IF EXISTS "cost_bytes", DROP COLUMN IF EXISTS "paused_at", DROP COLUMN IF EXISTS "release_tag", DROP COLUMN IF EXISTS "test", DROP COLUMN IF EXISTS "worker";--> statement-breakpoint
ALTER TABLE "devices" DROP COLUMN IF EXISTS "permissions";--> statement-breakpoint
ALTER TABLE "instances" ALTER COLUMN "status" SET DEFAULT 'provisioning';
