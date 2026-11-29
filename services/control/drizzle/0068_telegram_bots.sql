-- Telegram bots Vixi created for users through the manager bot (Managed Bots): bot id → Vixi user + Telegram owner.
CREATE TABLE IF NOT EXISTS "telegram_bots" (
  "bot_id" bigint PRIMARY KEY NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "owner_tg_id" bigint NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "telegram_bots_user_idx" ON "telegram_bots" ("user_id");
