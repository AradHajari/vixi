-- Multi-device placement (docs/handoffs/multi-device.md §3): runner facts per computer, pending handoff per instance. Additive only.
ALTER TABLE "devices" ADD COLUMN IF NOT EXISTS "runner_facts" jsonb;--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN IF NOT EXISTS "runner_facts_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "instances" ADD COLUMN IF NOT EXISTS "runner_handoff_to" text;
