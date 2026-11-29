-- Self-hosted servers: one row (the owner, who may register, the model keys typed in the app). Unused by the hosted service.
CREATE TABLE IF NOT EXISTS "self_hosted" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL CHECK ("id" = 1),
	"owner_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
	"registration_mode" text NOT NULL,
	"llm" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"chat_provider" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
