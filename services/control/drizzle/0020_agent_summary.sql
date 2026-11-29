-- Vixi AI for Work polish (branch ent-polish). Journal idx 16, when 1792400000800; 0019 (idx 15) is reserved for ent-chat.
-- A short human description of each teammate's job, shown on the teammate page instead of the job prompt.
-- Null = none written (kit teammates fall back to the kit's summary in the API).
ALTER TABLE "agents" ADD COLUMN IF NOT EXISTS "summary" text;
