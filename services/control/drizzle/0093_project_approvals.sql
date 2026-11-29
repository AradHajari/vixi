-- Per-project "Allow for project" approvals (docs/proposals/FACTORY-API.md): patterns the plugin auto-approves for coder
-- delegations. Additive only. Destructive/money/network classes are refused by the plugin and the API, never stored.
CREATE TABLE IF NOT EXISTS "project_approvals" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "project_id" uuid NOT NULL REFERENCES "projects"("id") ON DELETE cascade,
  "agent" text NOT NULL,
  "kind" text NOT NULL CHECK ("kind" IN ('command','edit','read','search')),
  "pattern" text NOT NULL CHECK (char_length("pattern") BETWEEN 1 AND 300),
  "path_scope" text CHECK ("path_scope" IS NULL OR char_length("path_scope") <= 500),
  "created_by" text DEFAULT 'user' NOT NULL CHECK ("created_by" IN ('user','agent')),
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "project_approvals_project_idx" ON "project_approvals" ("project_id", "created_at");
