-- "Connecting…" is client-local now (an open connect dialog): no row stores it. A legacy row that still holds a
-- credential goes back to connected (a broken one flips on first use through auth-failed / invalid_grant).
UPDATE "connections" SET "state" = CASE WHEN "vault_item_id" IS NULL THEN 'not_connected' ELSE 'connected' END, "updated_at" = now() WHERE "state" = 'connecting';--> statement-breakpoint
-- Disconnect's holder check: other live rows on the same OAuth client for the same provider account.
CREATE INDEX IF NOT EXISTS "connections_conn_account_idx" ON "connections" ("connection_id", "account");
