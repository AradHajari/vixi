-- QA-014 plan usage limits (docs/BILLING.md "Plan usage limits"): every personal model key now carries its plan's daily
-- allowance as its LiteLLM budget (max_budget + budget_duration 1d, spend reset to 0 so a lifetime total never blocks).
-- Keys only follow a plan when key_plan changes, so clear it for personal keys: the billing reconcile job
-- (applyEntitlements -> updateModelKey) re-issues each key with the budget on its next runs. Org grants (`org:%`) keep
-- the organization's pooled team budget and are untouched.
UPDATE plan_state SET key_plan = NULL WHERE key_plan IS NOT NULL AND key_plan NOT LIKE 'org:%';
