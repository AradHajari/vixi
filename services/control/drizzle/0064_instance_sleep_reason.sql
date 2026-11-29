-- Why the instance last went to sleep; a turn cut off by a sleep the person (or their org's kill switch) forced is not
-- resumed automatically on the next wake (QA 2026-10-29 UX-PERM-6, HERMES_RESUME_INTERRUPTED).
ALTER TABLE "instances" ADD COLUMN IF NOT EXISTS "last_sleep_reason" text;
