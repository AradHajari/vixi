-- Keys get the image model (gemini-nano-banana-2.1, docs/FILES.md): re-apply every key once via reconcileBilling.
UPDATE "plan_state" SET "key_plan" = NULL;
