-- Per-automation missed-run policy (upstream cron catch_up, docs/TIME.md addendum E). Recurring schedules catch up
-- (one run when control is back); one-shots and meeting-relative ones keep the grace rule and skip.
ALTER TABLE "automations" ADD COLUMN IF NOT EXISTS "catch_up" boolean DEFAULT true NOT NULL;--> statement-breakpoint
UPDATE "automations" SET "catch_up" = false WHERE "trigger"->>'type' IN ('at', 'calendar_relative');
