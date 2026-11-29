-- Security audit 2026-11-11 (sign-in, sessions, step-up). Additive only.
-- devices.authenticated_at: the last real sign-in on the device. Pairing no longer counts as one, so paired computers,
-- browsers and platform-held runtime devices stay null; devices that signed in before this column existed get created_at.
ALTER TABLE "devices" ADD COLUMN IF NOT EXISTS "authenticated_at" timestamp with time zone;--> statement-breakpoint
UPDATE "devices" SET "authenticated_at" = "created_at" WHERE "authenticated_at" IS NULL AND "platform" NOT IN ('node', 'browser') AND "public_key" <> 'platform-held';--> statement-breakpoint
-- magic_codes.ip_hash: keyed hash of the requesting IP, for the per address + requester send limit.
ALTER TABLE "magic_codes" ADD COLUMN IF NOT EXISTS "ip_hash" text;--> statement-breakpoint
-- node_pairings: who asked for the code, shown on the approve screen.
ALTER TABLE "node_pairings" ADD COLUMN IF NOT EXISTS "requester_ip" text;--> statement-breakpoint
ALTER TABLE "node_pairings" ADD COLUMN IF NOT EXISTS "requester_agent" text;
