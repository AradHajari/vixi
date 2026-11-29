-- History retention (services/retention.ts purgeUsageHistory): the daily job deletes usage_events by occurred_at and
-- usage_sessions by created_at across all users in small batches; the only index was per user (user_id, occurred_at), so
-- each run would scan the whole table. Small tables today, plain CREATE INDEX (migrations run in a transaction).
-- Personal audit retention uses the existing audit_org_idx (org_id IS NULL, at).
CREATE INDEX IF NOT EXISTS "usage_events_occurred_idx" ON "usage_events" USING btree ("occurred_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "usage_sessions_created_idx" ON "usage_sessions" USING btree ("created_at");
