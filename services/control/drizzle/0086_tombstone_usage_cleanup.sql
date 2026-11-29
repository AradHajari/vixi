-- Deleted accounts (services/account-deletion.ts) keep a users tombstone: usage-sync re-inserted their spend logs and the
-- billing reconcile backfilled their plan_state after the deletion's cascade had removed them. Both are fixed in code;
-- this removes what was written meanwhile (neither table is retained for accounting). Idempotent.
DELETE FROM "usage_events" WHERE "user_id" IN (SELECT "id" FROM "users" WHERE "email" LIKE '%@deleted.invalid');--> statement-breakpoint
DELETE FROM "plan_state" WHERE "user_id" IN (SELECT "id" FROM "users" WHERE "email" LIKE '%@deleted.invalid');
