-- Perf 2026-11-15 (pg_stat_statements): the activity reaper (delete ... where created_at < $1) and alert reads by kind
-- scanned the whole table on every run. Small tables, plain CREATE INDEX (migrations run in a transaction).
CREATE INDEX IF NOT EXISTS "activity_created_idx" ON "activity" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "alerts_kind_idx" ON "alerts" USING btree ("kind","created_at");
