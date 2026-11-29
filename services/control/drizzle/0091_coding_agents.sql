-- Software-factory Settings -> Coding agents (Lane E): per user and agent, the account-wide on/off, the last live test, and what the
-- user's computer last reported (detect facts + usage meters). Commands are control -> computer requests the app/node polls for.
-- Additive only (control runs migrate() at boot next to older user images). Never holds a key or token.
CREATE TABLE IF NOT EXISTS "coding_agent_prefs" (
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE cascade,
  "agent" text NOT NULL CHECK ("agent" IN ('hermes','claude-code','codex','opencode','cursor','antigravity')),
  "enabled" boolean DEFAULT true NOT NULL,
  "check_state" text DEFAULT 'never' NOT NULL CHECK ("check_state" IN ('never','ok','failed')),
  "check_at" timestamp with time zone,
  "check_ms" integer,
  "check_message" text,
  "detected" jsonb,
  "detected_at" timestamp with time zone,
  "computer_name" text,
  "meter" jsonb,
  PRIMARY KEY ("user_id", "agent")
);
CREATE TABLE IF NOT EXISTS "coding_agent_commands" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE cascade,
  "agent" text NOT NULL,
  "kind" text NOT NULL CHECK ("kind" IN ('connect','check')),
  "state" text DEFAULT 'pending' NOT NULL CHECK ("state" IN ('pending','done')),
  "result" jsonb,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "done_at" timestamp with time zone
);
CREATE INDEX IF NOT EXISTS "coding_agent_commands_user_pending" ON "coding_agent_commands" ("user_id", "state", "created_at");
