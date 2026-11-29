-- 2026-11-25: the top plan (Pro) runs gemini-4-neon for both tiers: gemini-4-neon-low (Fast, default) and gemini-4-neon-high (Best).
-- Keys only follow a plan when key_plan changes, so clear it: reconcileBilling re-issues every key once with the new model list
-- (same trick as 0094 / 0092). Deploy the model proxy (which serves the two aliases) BEFORE this runs.
UPDATE "plan_state" SET "key_plan" = NULL;
