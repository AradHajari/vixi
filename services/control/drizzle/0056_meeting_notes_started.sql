-- `processing` meant both "call ended, waiting for the transcript" and "notes job running", so the claim guard refused the normal Recall order.
ALTER TABLE "meeting_bots" ADD COLUMN IF NOT EXISTS "notes_started_at" timestamp with time zone;
