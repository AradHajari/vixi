-- 2026-11-25: the top plan's Fast tier is gemini-4-neon-medium (neon at medium thinking). Keys only follow a plan when key_plan
-- changes, so clear it: reconcileBilling re-issues every key once with the new allow-list (same trick as 0095). Deploy the model
-- proxy (which serves gemini-4-neon-medium) BEFORE this runs.
UPDATE "plan_state" SET "key_plan" = NULL;
