-- On-device runner (docs/perf/on-device-offload.md): one runner per user at a time, fenced by a generation. Additive only.
ALTER TABLE "instances" ADD COLUMN IF NOT EXISTS "runner_kind" text DEFAULT 'cloud' NOT NULL;--> statement-breakpoint
ALTER TABLE "instances" ADD COLUMN IF NOT EXISTS "runner_device_id" uuid;--> statement-breakpoint
ALTER TABLE "instances" ADD COLUMN IF NOT EXISTS "runner_gen" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "instances" ADD COLUMN IF NOT EXISTS "runner_token_hash" text;--> statement-breakpoint
ALTER TABLE "instances" ADD COLUMN IF NOT EXISTS "runner_online" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "instances" ADD COLUMN IF NOT EXISTS "runner_seen_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "instances" ADD COLUMN IF NOT EXISTS "runner_ckpt_key" text;--> statement-breakpoint
ALTER TABLE "instances" ADD COLUMN IF NOT EXISTS "runner_ckpt_sha" text;--> statement-breakpoint
ALTER TABLE "instances" ADD COLUMN IF NOT EXISTS "runner_ckpt_gen" integer;--> statement-breakpoint
ALTER TABLE "instances" ADD COLUMN IF NOT EXISTS "runner_ckpt_by" text;--> statement-breakpoint
ALTER TABLE "instances" ADD COLUMN IF NOT EXISTS "runner_ckpt_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "instances" ADD COLUMN IF NOT EXISTS "runner_ckpt_pending" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "instances_runner_token_uq" ON "instances" ("runner_token_hash");
