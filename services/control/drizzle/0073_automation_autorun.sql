-- Missed vs failed (docs/TIME.md addendum F). Catch up is the default for every trigger type: the 0070 rows that were set
-- to skip only because they were one-time / meeting-relative go back to the default (no user could choose before 0070).
-- Runs get a retry clock (the engine retries a run that could not start with backoff; the sweep must not kick it early)
-- and a count of agent-turn retries (a turn that failed mid-way is continued in the same chat, at most twice).
UPDATE "automations" SET "catch_up" = true WHERE "trigger"->>'type' IN ('at', 'calendar_relative') AND "catch_up" = false;--> statement-breakpoint
ALTER TABLE "automation_runs" ADD COLUMN IF NOT EXISTS "next_attempt_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "automation_runs" ADD COLUMN IF NOT EXISTS "turn_attempts" integer DEFAULT 0 NOT NULL;
