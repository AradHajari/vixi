-- Personal always-on agents and the Tasks rewrite (docs/AGENTS.md). Additive.
-- user_agents: a named agent of one person (role, instructions, its own memory, check-ins, daily cap).
-- todos.agent_id / run_summary: a todo handed to an agent, and one line from the run that worked on it.
-- automations.agent_id / system / held_by_agent: an agent's routines, the hidden carrier rows of agent and task runs,
-- and "paused because its agent is paused". todo_suggestions: list changes the AI proposes until the person decides.
CREATE TABLE IF NOT EXISTS "user_agents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
	"name" text NOT NULL,
	"emoji" text DEFAULT '🤖' NOT NULL,
	"color" text,
	"role" text DEFAULT '' NOT NULL,
	"instructions" text DEFAULT '' NOT NULL,
	"state" text DEFAULT 'active' NOT NULL,
	"mode" text DEFAULT 'smart' NOT NULL,
	"checkin_min" integer,
	"daily_runs" integer DEFAULT 24 NOT NULL,
	"daily_budget_cents" integer,
	"node" text,
	"deliver" text DEFAULT 'app' NOT NULL,
	"memory" text DEFAULT '' NOT NULL,
	"memory_updated_at" timestamp with time zone,
	"memory_by" text,
	"cap_notified_on" date,
	"created_by" text DEFAULT 'user' NOT NULL,
	"source_session_id" text,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "user_agents_user_idx" ON "user_agents" ("user_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "todo_suggestions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
	"kind" text NOT NULL,
	"todo_id" uuid,
	"title" text DEFAULT '' NOT NULL,
	"fields" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"reason" text DEFAULT '' NOT NULL,
	"agent_id" uuid,
	"session_id" text,
	"status" text DEFAULT 'open' NOT NULL,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "todo_suggestions_user_idx" ON "todo_suggestions" ("user_id", "status", "created_at");--> statement-breakpoint
ALTER TABLE "todos" ADD COLUMN IF NOT EXISTS "agent_id" uuid;--> statement-breakpoint
ALTER TABLE "todos" ADD COLUMN IF NOT EXISTS "run_summary" text;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "todos_ai_open_idx" ON "todos" ("user_id") WHERE "assignee" = 'vixi' AND "done_at" IS NULL AND "deleted_at" IS NULL;--> statement-breakpoint
ALTER TABLE "automations" ADD COLUMN IF NOT EXISTS "agent_id" uuid;--> statement-breakpoint
ALTER TABLE "automations" ADD COLUMN IF NOT EXISTS "system" text;--> statement-breakpoint
ALTER TABLE "automations" ADD COLUMN IF NOT EXISTS "held_by_agent" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "automations_agent_idx" ON "automations" ("agent_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "automations_agent_carrier_uq" ON "automations" ("agent_id") WHERE "system" = 'agent' AND "deleted_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "automations_tasks_carrier_uq" ON "automations" ("user_id") WHERE "system" = 'tasks' AND "deleted_at" IS NULL;
