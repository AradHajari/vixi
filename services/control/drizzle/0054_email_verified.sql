-- Pre-hijack defence: password sign-ups prove nothing about the address, so they start unverified and only an emailed code, Google or SSO sign-in
-- verifies (and, on an account that was never verified, discards the password someone else set). Everyone who exists today is grandfathered in.
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "email_verified_at" timestamp with time zone;
--> statement-breakpoint
UPDATE "users" SET "email_verified_at" = "created_at" WHERE "email_verified_at" IS NULL;
