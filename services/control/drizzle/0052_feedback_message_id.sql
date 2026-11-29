-- "Report this answer" (kind = 'content') carries the message id; `kind` already exists from 0051. IF NOT EXISTS keeps both safe to re-run.
ALTER TABLE "feedback" ADD COLUMN IF NOT EXISTS "kind" text DEFAULT 'problem' NOT NULL;
--> statement-breakpoint
ALTER TABLE "feedback" ADD COLUMN IF NOT EXISTS "message_id" text;
