-- Vixi AI for Work E0 (docs/enterprise/CONTRACT.md §1.1). Hand-written: partial and NULLS NOT DISTINCT unique indexes.
CREATE TABLE "orgs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"kind" text DEFAULT 'company' NOT NULL,
	"plan" text DEFAULT 'team' NOT NULL,
	"seats" integer DEFAULT 1 NOT NULL,
	"settings" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);--> statement-breakpoint
CREATE UNIQUE INDEX "orgs_slug_uq" ON "orgs" USING btree ("slug");--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "kind" text DEFAULT 'person' NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "org_id" uuid REFERENCES "orgs"("id") ON DELETE SET NULL;--> statement-breakpoint
CREATE INDEX "users_org_idx" ON "users" USING btree ("org_id");--> statement-breakpoint
CREATE TABLE "org_domains" (
	"org_id" uuid NOT NULL REFERENCES "orgs"("id") ON DELETE CASCADE,
	"domain" text NOT NULL,
	"verify_token" text NOT NULL,
	"verified_at" timestamp with time zone,
	"auto_join" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	PRIMARY KEY ("org_id", "domain")
);--> statement-breakpoint
CREATE UNIQUE INDEX "org_domains_verified_uq" ON "org_domains" USING btree ("domain") WHERE "verified_at" is not null;--> statement-breakpoint
CREATE TABLE "groups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL REFERENCES "orgs"("id") ON DELETE CASCADE,
	"parent_id" uuid REFERENCES "groups"("id") ON DELETE SET NULL,
	"name" text NOT NULL,
	"external_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX "groups_name_uq" ON "groups" USING btree ("org_id","name","parent_id") NULLS NOT DISTINCT;--> statement-breakpoint
CREATE TABLE "memberships" (
	"org_id" uuid NOT NULL REFERENCES "orgs"("id") ON DELETE CASCADE,
	"user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
	"role" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	PRIMARY KEY ("org_id", "user_id")
);--> statement-breakpoint
CREATE INDEX "memberships_user_idx" ON "memberships" USING btree ("user_id");--> statement-breakpoint
CREATE TABLE "group_members" (
	"group_id" uuid NOT NULL REFERENCES "groups"("id") ON DELETE CASCADE,
	"user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
	PRIMARY KEY ("group_id", "user_id")
);--> statement-breakpoint
CREATE TABLE "invites" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL REFERENCES "orgs"("id") ON DELETE CASCADE,
	"email" text NOT NULL,
	"role" text NOT NULL,
	"group_ids" uuid[] DEFAULT '{}' NOT NULL,
	"token_hash" text NOT NULL,
	"invited_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"accepted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX "invites_token_uq" ON "invites" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "invites_org_idx" ON "invites" USING btree ("org_id","email");--> statement-breakpoint
CREATE TABLE "org_sso" (
	"org_id" uuid PRIMARY KEY NOT NULL REFERENCES "orgs"("id") ON DELETE CASCADE,
	"kind" text NOT NULL,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"enforce" boolean DEFAULT false NOT NULL,
	"scim_token_hash" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE "org_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL REFERENCES "orgs"("id") ON DELETE CASCADE,
	"provider" text NOT NULL,
	"vault_item_id" uuid,
	"installed_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
	"scopes" text[],
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX "org_connections_org_idx" ON "org_connections" USING btree ("org_id","provider");--> statement-breakpoint
CREATE TABLE "org_billing" (
	"org_id" uuid PRIMARY KEY NOT NULL REFERENCES "orgs"("id") ON DELETE CASCADE,
	"processor" text NOT NULL,
	"customer_id" text NOT NULL,
	"subscription_id" text,
	"plan" text,
	"interval" text,
	"seats" integer,
	"status" text,
	"current_period_end" timestamp with time zone,
	"budget_synced_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX "org_billing_sub_uq" ON "org_billing" USING btree ("processor","subscription_id");--> statement-breakpoint
-- Spaces moved here from 0011 (org creation needs them); columns exactly per CONTRACT §1.2.
CREATE TABLE "spaces" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL REFERENCES "orgs"("id") ON DELETE CASCADE,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"owner_id" uuid REFERENCES "users"("id") ON DELETE SET NULL,
	"classification" text DEFAULT 'internal' NOT NULL,
	"discoverable" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "spaces_restricted_hidden" CHECK ("kind" <> 'restricted' OR NOT "discoverable")
);--> statement-breakpoint
CREATE INDEX "spaces_org_idx" ON "spaces" USING btree ("org_id","kind");--> statement-breakpoint
CREATE TABLE "space_members" (
	"space_id" uuid NOT NULL REFERENCES "spaces"("id") ON DELETE CASCADE,
	"principal_type" text NOT NULL,
	"principal_id" uuid,
	"role" text DEFAULT 'reader' NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX "space_members_uq" ON "space_members" USING btree ("space_id","principal_type","principal_id") NULLS NOT DISTINCT;--> statement-breakpoint
CREATE INDEX "space_members_principal_idx" ON "space_members" USING btree ("principal_type","principal_id");--> statement-breakpoint
ALTER TABLE "audit" ADD COLUMN "org_id" uuid;--> statement-breakpoint
ALTER TABLE "audit" ADD COLUMN "on_behalf_of" uuid;--> statement-breakpoint
ALTER TABLE "audit" ADD COLUMN "evidence_ref" text;--> statement-breakpoint
CREATE INDEX "audit_org_idx" ON "audit" USING btree ("org_id","created_at");
