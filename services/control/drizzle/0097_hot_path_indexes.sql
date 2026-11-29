-- BE-15: Hot sweep & lookup partial/composite indexes (migrations run in a transaction, so plain CREATE INDEX).
CREATE INDEX IF NOT EXISTS "automation_runs_live_created_idx" ON "automation_runs" USING btree ("created_at") WHERE "status" IN ('queued', 'waking', 'running');--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mandates_user_signed_idx" ON "mandates" USING btree ("user_id", "signed_at") WHERE "status" IN ('processing', 'requires_action', 'authorized', 'succeeded', 'partially_refunded');--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "devices_user_active_idx" ON "devices" USING btree ("user_id") WHERE "revoked_at" IS NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "connection_flows_pending_exp_idx" ON "connection_flows" USING btree ("expires_at") WHERE "state" = 'pending';
