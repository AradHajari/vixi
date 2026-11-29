-- Who started the current awake window (the wake actor): a scheduler/automation wake with nobody around only holds the
-- instance for a short grace, not the full idle window (services/reaper.ts sleepDecision). Additive only.
ALTER TABLE "instances" ADD COLUMN IF NOT EXISTS "woke_by" text;
