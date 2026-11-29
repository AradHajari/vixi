-- Workspaces (docs/handoffs/workspaces-contract.md A): named groups of chats with a Vixi-maintained brief, a next-up todo
-- list and a per-chat log. Assignment lives in workspace_sessions (chat_sessions is the instance-written cache). Additive only.
CREATE TABLE IF NOT EXISTS "workspaces" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE cascade,
  "name" text NOT NULL CHECK (char_length("name") BETWEEN 1 AND 80),
  "emoji" text CHECK ("emoji" IS NULL OR char_length("emoji") <= 16),
  "color" text CHECK ("color" IS NULL OR char_length("color") <= 24),
  "kind" text DEFAULT 'general' NOT NULL CHECK ("kind" IN ('general','learning','jobs','coding','research','personal')),
  "status" text DEFAULT 'active' NOT NULL CHECK ("status" IN ('active','paused','done')),
  "goal" text DEFAULT '' NOT NULL CHECK (char_length("goal") <= 500),
  "brief" jsonb DEFAULT '{"summary":"","done":[],"facts":[]}'::jsonb NOT NULL,
  "brief_version" integer DEFAULT 1 NOT NULL,
  "todo_list_id" uuid REFERENCES "todo_lists"("id") ON DELETE set null,
  "pinned" boolean DEFAULT false NOT NULL,
  "archived_at" timestamp with time zone,
  "last_active_at" timestamp with time zone DEFAULT now() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "workspaces_user_active_idx" ON "workspaces" ("user_id", "archived_at", "last_active_at" DESC);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "workspace_sessions" (
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE cascade,
  "session_id" text NOT NULL,
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE cascade,
  "added_by" text NOT NULL CHECK ("added_by" IN ('user','agent','auto')),
  "added_at" timestamp with time zone DEFAULT now() NOT NULL,
  PRIMARY KEY ("user_id", "session_id")
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "workspace_sessions_workspace_idx" ON "workspace_sessions" ("workspace_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "workspace_log" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE cascade,
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE cascade,
  "session_id" text NOT NULL,
  "summary" text NOT NULL CHECK (char_length("summary") <= 600),
  "done" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "next" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "workspace_log_ws_session_uq" ON "workspace_log" ("workspace_id", "session_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "workspace_brief_versions" (
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE cascade,
  "version" integer NOT NULL,
  "brief" jsonb NOT NULL,
  "actor" text NOT NULL CHECK ("actor" IN ('user','agent')),
  "session_id" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  PRIMARY KEY ("workspace_id", "version")
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "workspace_suggestions" (
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE cascade,
  "session_id" text NOT NULL,
  "workspace_id" uuid REFERENCES "workspaces"("id") ON DELETE cascade,
  "new_name" text,
  "new_emoji" text,
  "related_session_ids" text[] DEFAULT '{}' NOT NULL,
  "confidence" real DEFAULT 0 NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "dismissed_at" timestamp with time zone,
  PRIMARY KEY ("user_id", "session_id")
);
