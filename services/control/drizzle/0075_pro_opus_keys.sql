-- Pro's Best tier is now Opus (packages/protocol billing.ts models.allowed). Model keys only follow a plan when key_plan
-- changes, so clear it for personal Pro keys: the billing reconcile job (applyEntitlements) re-issues each key with the
-- new model list within its next run. Org grants (`org:%`) are untouched.
UPDATE plan_state SET key_plan = NULL WHERE key_plan = 'pro';
