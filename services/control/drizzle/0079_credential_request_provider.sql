-- QA-160: "Continue with Google / Apple" on a site-login request. A request can now end as `social` (status is plain text,
-- no constraint) and remembers which provider the user chose; no password or token is ever stored for it.
ALTER TABLE "credential_requests" ADD COLUMN IF NOT EXISTS "provider" text;
