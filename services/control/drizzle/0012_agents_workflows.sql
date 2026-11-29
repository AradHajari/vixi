-- Vixi AI for Work E2.1 (docs/enterprise/CONTRACT.md §1.3): AI teammates, tasks, delegations, workflows.
-- Hand-written. Depends only on 0010 (orgs, users); never on 0011 (knowledge).
CREATE TABLE "agents" (
	"user_id" uuid PRIMARY KEY NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
	"org_id" uuid NOT NULL REFERENCES "orgs"("id") ON DELETE CASCADE,
	"owner_id" uuid NOT NULL REFERENCES "users"("id"),
	"name" text NOT NULL,
	"avatar" text,
	"job" text NOT NULL,
	"template" text,
	"stage" text DEFAULT 'shadow' NOT NULL,
	"space_ids" uuid[] DEFAULT '{}' NOT NULL,
	"tools" text[] DEFAULT '{*}' NOT NULL,
	"browser_domains" jsonb DEFAULT '{"allow":[],"deny":[]}'::jsonb NOT NULL,
	"budget_cents_month" integer DEFAULT 0 NOT NULL,
	"spent_cents_month" integer DEFAULT 0 NOT NULL,
	"schedule" jsonb,
	"mailbox" text,
	"slack_identity" jsonb,
	"digest" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agents_stage_ck" CHECK ("stage" IN ('draft','shadow','supervised','autonomous','paused','retired'))
);--> statement-breakpoint
CREATE UNIQUE INDEX "agents_mailbox_uq" ON "agents" USING btree ("mailbox") WHERE "mailbox" is not null;--> statement-breakpoint
CREATE INDEX "agents_org_idx" ON "agents" USING btree ("org_id","stage");--> statement-breakpoint
CREATE INDEX "agents_owner_idx" ON "agents" USING btree ("owner_id");--> statement-breakpoint
CREATE TABLE "agent_tasks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agent_id" uuid NOT NULL REFERENCES "agents"("user_id") ON DELETE CASCADE,
	"org_id" uuid NOT NULL REFERENCES "orgs"("id") ON DELETE CASCADE,
	"source" text DEFAULT 'web' NOT NULL,
	"requested_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
	"title" text NOT NULL,
	"input" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"proposal" jsonb,
	"accepted" boolean,
	"result" jsonb,
	"cost_cents" integer DEFAULT 0 NOT NULL,
	"session_id" text,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_tasks_status_ck" CHECK ("status" IN ('queued','running','waiting_approval','done','failed','cancelled'))
);--> statement-breakpoint
CREATE INDEX "agent_tasks_agent_idx" ON "agent_tasks" USING btree ("agent_id","created_at");--> statement-breakpoint
CREATE INDEX "agent_tasks_org_idx" ON "agent_tasks" USING btree ("org_id","created_at");--> statement-breakpoint
CREATE INDEX "agent_tasks_session_idx" ON "agent_tasks" USING btree ("agent_id","session_id") WHERE "session_id" is not null;--> statement-breakpoint
CREATE INDEX "agent_tasks_queued_idx" ON "agent_tasks" USING btree ("status") WHERE "status" = 'queued';--> statement-breakpoint
CREATE TABLE "delegations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL REFERENCES "orgs"("id") ON DELETE CASCADE,
	"grantor_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
	"agent_id" uuid NOT NULL REFERENCES "agents"("user_id") ON DELETE CASCADE,
	"tools" text[] NOT NULL,
	"resources" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX "delegations_agent_idx" ON "delegations" USING btree ("agent_id","grantor_id") WHERE "revoked_at" is null;--> statement-breakpoint
CREATE INDEX "delegations_grantor_idx" ON "delegations" USING btree ("grantor_id");--> statement-breakpoint
CREATE TABLE "workflows" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL REFERENCES "orgs"("id") ON DELETE CASCADE,
	"owner_id" uuid NOT NULL REFERENCES "users"("id"),
	"agent_id" uuid REFERENCES "agents"("user_id") ON DELETE SET NULL,
	"name" text NOT NULL,
	"description" text,
	"version" integer DEFAULT 1 NOT NULL,
	"graph" jsonb NOT NULL,
	"trigger" jsonb,
	"status" text DEFAULT 'draft' NOT NULL,
	"budget_cents_run" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workflows_status_ck" CHECK ("status" IN ('draft','active','paused'))
);--> statement-breakpoint
CREATE INDEX "workflows_org_idx" ON "workflows" USING btree ("org_id","status");--> statement-breakpoint
CREATE TABLE "workflow_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workflow_id" uuid NOT NULL REFERENCES "workflows"("id") ON DELETE CASCADE,
	"version" integer NOT NULL,
	"org_id" uuid NOT NULL REFERENCES "orgs"("id") ON DELETE CASCADE,
	"trigger_payload" jsonb,
	"mode" text DEFAULT 'live' NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"steps" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"cost_cents" integer DEFAULT 0 NOT NULL,
	"billed" boolean DEFAULT true NOT NULL,
	"error" text,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX "workflow_runs_workflow_idx" ON "workflow_runs" USING btree ("workflow_id","created_at");--> statement-breakpoint
CREATE INDEX "workflow_runs_org_idx" ON "workflow_runs" USING btree ("org_id","created_at");
