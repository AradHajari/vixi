-- Logins are scoped to a site: the credential request and the vault item remember the origin they were saved for.
ALTER TABLE "vault_items" ADD COLUMN IF NOT EXISTS "origin" text;
--> statement-breakpoint
ALTER TABLE "credential_requests" ADD COLUMN IF NOT EXISTS "origin" text;
