-- Vixi AI for Work E3.1: the "Vixi AI for Work" Slack app (one workspace install per org) and the Slack user → org user map.
-- The bot token lives in a vault item owned by the org's system agent (org_connections.vault_item_id, provider 'slack_work').
-- 0015 is left for ent-workflows (0015_workflows_extra). Journal idx 12, when 1792400000400.
CREATE TABLE "slack_installs" (
	"team_id" text PRIMARY KEY,
	"org_id" uuid NOT NULL REFERENCES "orgs"("id") ON DELETE CASCADE,
	"connection_id" uuid NOT NULL REFERENCES "org_connections"("id") ON DELETE CASCADE,
	"team_name" text,
	"enterprise_id" text,
	"app_id" text,
	"bot_user_id" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"installed_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
	"disabled_reason" text,
	"disabled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX "slack_installs_org_active_uq" ON "slack_installs" ("org_id") WHERE "status" = 'active';--> statement-breakpoint
CREATE TABLE "slack_users" (
	"team_id" text NOT NULL,
	"slack_user_id" text NOT NULL,
	"org_id" uuid NOT NULL REFERENCES "orgs"("id") ON DELETE CASCADE,
	"user_id" uuid REFERENCES "users"("id") ON DELETE CASCADE,
	"email" text,
	"is_bot" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	PRIMARY KEY ("team_id", "slack_user_id")
);--> statement-breakpoint
CREATE INDEX "slack_users_user_idx" ON "slack_users" ("user_id");
