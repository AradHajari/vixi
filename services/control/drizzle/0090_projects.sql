-- Software-factory projects (docs/proposals/FACTORY-API.md): a project groups repo folders on a computer, its chats, a versioned
-- memory text and the agent policy. Additive only (control runs migrate() at boot next to older user images).
CREATE TABLE IF NOT EXISTS "projects" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE cascade,
  "name" text NOT NULL CHECK (char_length("name") BETWEEN 1 AND 120),
  "emoji" text CHECK ("emoji" IS NULL OR char_length("emoji") <= 16),
  "color" text CHECK ("color" IS NULL OR char_length("color") <= 24),
  "computer_id" text,
  "status" text DEFAULT 'ready' NOT NULL CHECK ("status" IN ('ready','cloning','error')),
  "status_detail" text,
  "agent_policy" jsonb DEFAULT '{"allow":null,"defaultAgent":"hermes","defaultModel":null}'::jsonb NOT NULL,
  "memory" text DEFAULT '' NOT NULL,
  "memory_version" integer DEFAULT 1 NOT NULL,
  "memory_by" text DEFAULT 'user' NOT NULL CHECK ("memory_by" IN ('user','agent','detect')),
  "memory_updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "pinned" boolean DEFAULT false NOT NULL,
  "archived_at" timestamp with time zone,
  "last_active_at" timestamp with time zone DEFAULT now() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "projects_user_idx" ON "projects" ("user_id", "archived_at", "last_active_at" DESC);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "project_repos" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "project_id" uuid NOT NULL REFERENCES "projects"("id") ON DELETE cascade,
  "path" text NOT NULL,
  "name" text NOT NULL,
  "kind" text DEFAULT 'folder' NOT NULL CHECK ("kind" IN ('folder','github')),
  "remote_url" text,
  "default_branch" text,
  "vcs" text DEFAULT 'git' NOT NULL CHECK ("vcs" IN ('git','none')),
  "position" integer DEFAULT 0 NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "project_repos_project_idx" ON "project_repos" ("project_id", "position");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "project_chats" (
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE cascade,
  "session_id" text NOT NULL,
  "project_id" uuid NOT NULL REFERENCES "projects"("id") ON DELETE cascade,
  "repo_id" uuid REFERENCES "project_repos"("id") ON DELETE set null,
  "mode" text DEFAULT 'shared' NOT NULL CHECK ("mode" IN ('worktree','shared','scratch')),
  "worktree_path" text,
  "worktree_branch" text,
  "base_branch" text,
  "added_at" timestamp with time zone DEFAULT now() NOT NULL,
  PRIMARY KEY ("user_id", "session_id")
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "project_chats_project_idx" ON "project_chats" ("project_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "project_memory_versions" (
  "project_id" uuid NOT NULL REFERENCES "projects"("id") ON DELETE cascade,
  "version" integer NOT NULL,
  "text" text NOT NULL,
  "actor" text NOT NULL CHECK ("actor" IN ('user','agent','detect')),
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  PRIMARY KEY ("project_id", "version")
);
