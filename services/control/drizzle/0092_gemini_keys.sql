-- 2026-11-23 Gemini migration: model keys carry the plan's model list (now gemini-4-*, gemini-nano-banana-2.1), and keys only
-- follow a plan when key_plan changes, so clear it: reconcileBilling re-issues every key once (same trick as 0007).
UPDATE "plan_state" SET "key_plan" = NULL;
