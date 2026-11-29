-- Invites: the accept token sealed at rest (VAULT_MASTER_KEY) so admins can copy the link again and Resend reuses it;
-- legacy rows (NULL) get a fresh token on Resend.
ALTER TABLE "invites" ADD COLUMN "token_sealed" text;--> statement-breakpoint
ALTER TABLE "invites" ADD COLUMN "last_sent_at" timestamp with time zone;
