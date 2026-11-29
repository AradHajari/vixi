-- Vixi AI for Work E2.2/E2.6 (docs/enterprise/CONTRACT.md §1.4): policies, approvals, audit exports, metrics, exposure.
-- Hand-written. Depends on 0010 and 0012; never on 0011 (exposure_findings.source_id/document_id carry no FK so this
-- migration doesn't need the knowledge tables).
CREATE TABLE "policies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL REFERENCES "orgs"("id") ON DELETE CASCADE,
	"scope" text NOT NULL,
	"scope_id" text,
	"rules" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "policies_scope_ck" CHECK ("scope" IN ('org','role','group','agent','workflow')),
	CONSTRAINT "policies_org_scope_ck" CHECK ("scope" <> 'org' OR "scope_id" IS NULL)
);--> statement-breakpoint
CREATE UNIQUE INDEX "policies_scope_uq" ON "policies" USING btree ("org_id","scope","scope_id") NULLS NOT DISTINCT;--> statement-breakpoint
CREATE TABLE "approvals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL REFERENCES "orgs"("id") ON DELETE CASCADE,
	"requester_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
	"approver_id" uuid REFERENCES "users"("id") ON DELETE SET NULL,
	"on_behalf_of" uuid REFERENCES "users"("id") ON DELETE SET NULL,
	"run_ref" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"tool" text NOT NULL,
	"args_preview" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"risk" jsonb NOT NULL,
	"tainted" boolean DEFAULT false NOT NULL,
	"reason" text,
	"requires_passkey" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"channel" text,
	"note" text,
	"decided_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
	"decided_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "approvals_status_ck" CHECK ("status" IN ('pending','approved','denied','expired'))
);--> statement-breakpoint
CREATE INDEX "approvals_org_idx" ON "approvals" USING btree ("org_id","status","created_at");--> statement-breakpoint
CREATE INDEX "approvals_approver_idx" ON "approvals" USING btree ("approver_id","status");--> statement-breakpoint
CREATE INDEX "approvals_requester_idx" ON "approvals" USING btree ("requester_id","created_at");--> statement-breakpoint
CREATE INDEX "approvals_pending_exp_idx" ON "approvals" USING btree ("expires_at") WHERE "status" = 'pending';--> statement-breakpoint
CREATE TABLE "audit_exports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL REFERENCES "orgs"("id") ON DELETE CASCADE,
	"kind" text NOT NULL,
	"config" jsonb NOT NULL,
	"cursor" bigint DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"last_error" text,
	"last_run_at" timestamp with time zone,
	"created_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "audit_exports_kind_ck" CHECK ("kind" IN ('s3','splunk','datadog','webhook')),
	CONSTRAINT "audit_exports_status_ck" CHECK ("status" IN ('active','paused','failing'))
);--> statement-breakpoint
CREATE INDEX "audit_exports_org_idx" ON "audit_exports" USING btree ("org_id");--> statement-breakpoint
CREATE TABLE "org_metrics" (
	"org_id" uuid NOT NULL REFERENCES "orgs"("id") ON DELETE CASCADE,
	"day" date NOT NULL,
	"metric" text NOT NULL,
	"value" numeric NOT NULL,
	PRIMARY KEY ("org_id","day","metric")
);--> statement-breakpoint
CREATE TABLE "exposure_findings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL REFERENCES "orgs"("id") ON DELETE CASCADE,
	"source_id" uuid,
	"document_id" uuid,
	"kind" text NOT NULL,
	"severity" text NOT NULL,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"found_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "exposure_findings_kind_ck" CHECK ("kind" IN ('link_public','anyone_in_org','external_guest','secret_in_channel','everyone_group','stale_share')),
	CONSTRAINT "exposure_findings_status_ck" CHECK ("status" IN ('open','fixed','ignored'))
);--> statement-breakpoint
CREATE INDEX "exposure_findings_org_idx" ON "exposure_findings" USING btree ("org_id","status");--> statement-breakpoint
CREATE INDEX "audit_org_id_idx" ON "audit" USING btree ("org_id","id");
