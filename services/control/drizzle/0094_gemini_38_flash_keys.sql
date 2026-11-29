-- 2026-11-23: gemini-3.8-flash is the Fast, base and default model for every plan; neon is the only Smart option (Pro). Carbon and
-- hydrogen leave the plan model lists (the proxy keeps routing aliases for the old names). Keys only follow a plan when key_plan
-- changes, so clear it: reconcileBilling re-issues every key once with the new model list (same trick as 0092 / 0007).
UPDATE "plan_state" SET "key_plan" = NULL;
