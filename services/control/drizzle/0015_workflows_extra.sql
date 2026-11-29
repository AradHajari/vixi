-- Vixi AI for Work E2.4/E2.5/E2.6/E2.7 (docs/enterprise/CONTRACT.md §1.3, §1.4, §4): workflow versions, durable run state,
-- exactly-once side effects, webhook secrets, org legal hold. Hand-written. Depends on 0010/0012 only.
ALTER TABLE "workflows" ADD COLUMN "hook_secret" text;--> statement-breakpoint
ALTER TABLE "workflows" ADD COLUMN "source" jsonb;--> statement-breakpoint
CREATE TABLE "workflow_versions" (
	"workflow_id" uuid NOT NULL REFERENCES "workflows"("id") ON DELETE CASCADE,
	"version" integer NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"graph" jsonb NOT NULL,
	"trigger" jsonb,
	"budget_cents_run" integer,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	PRIMARY KEY ("workflow_id", "version")
);--> statement-breakpoint
INSERT INTO "workflow_versions" ("workflow_id", "version", "name", "description", "graph", "trigger", "budget_cents_run", "created_by", "created_at")
	SELECT "id", "version", "name", "description", "graph", "trigger", "budget_cents_run", "owner_id", "updated_at" FROM "workflows";--> statement-breakpoint
ALTER TABLE "workflow_runs" ADD COLUMN "trigger_key" text;--> statement-breakpoint
ALTER TABLE "workflow_runs" ADD COLUMN "replay_of" uuid REFERENCES "workflow_runs"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "workflow_runs" ADD COLUMN "triggered_by" uuid;--> statement-breakpoint
ALTER TABLE "workflow_runs" ADD COLUMN "agent_id" uuid;--> statement-breakpoint
ALTER TABLE "workflow_runs" ADD COLUMN "estimate_cents" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "workflow_runs" ADD COLUMN "tainted" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "workflow_runs" ADD COLUMN "lease_owner" text;--> statement-breakpoint
ALTER TABLE "workflow_runs" ADD COLUMN "lease_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "workflow_runs" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "workflow_runs" ADD CONSTRAINT "workflow_runs_status_ck" CHECK ("status" IN ('queued','running','waiting','succeeded','failed','cancelled','refused'));--> statement-breakpoint
CREATE UNIQUE INDEX "workflow_runs_trigger_key_uq" ON "workflow_runs" USING btree ("workflow_id", "trigger_key") WHERE "trigger_key" is not null;--> statement-breakpoint
CREATE INDEX "workflow_runs_active_idx" ON "workflow_runs" USING btree ("status", "updated_at") WHERE "status" in ('queued','running','waiting');--> statement-breakpoint
CREATE TABLE "workflow_effects" (
	"idem_key" text PRIMARY KEY NOT NULL,
	"run_id" uuid NOT NULL REFERENCES "workflow_runs"("id") ON DELETE CASCADE,
	"node_id" text NOT NULL,
	"status" text DEFAULT 'started' NOT NULL,
	"result" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "workflow_effects_status_ck" CHECK ("status" IN ('started','done'))
);--> statement-breakpoint
CREATE INDEX "workflow_effects_run_idx" ON "workflow_effects" USING btree ("run_id");--> statement-breakpoint
ALTER TABLE "orgs" ADD COLUMN "legal_hold" boolean DEFAULT false NOT NULL;
