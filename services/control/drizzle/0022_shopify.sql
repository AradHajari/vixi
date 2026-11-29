CREATE TABLE IF NOT EXISTS "shopify_stores" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"shop" text NOT NULL,
	"name" text,
	"state" text DEFAULT 'connected' NOT NULL,
	"install_kind" text NOT NULL,
	"vault_item_id" uuid,
	"scopes" text[],
	"plan" text,
	"currency" text,
	"approval_mode" text DEFAULT 'storefront' NOT NULL,
	"confirm_high_risk" boolean DEFAULT false NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"last_check_at" timestamp with time zone,
	"last_check_ok" boolean,
	"last_check_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "shopify_agent_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"label" text NOT NULL,
	"token_hash" text NOT NULL,
	"token_prefix" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone,
	"last_tool_name" text,
	"revoked_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "shopify_coding_tasks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"title" text NOT NULL,
	"brief" text NOT NULL,
	"preferred_kind" text,
	"status" text DEFAULT 'queued' NOT NULL,
	"claimed_by" uuid,
	"progress" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"result" text,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"claimed_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "shopify_approvals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"client_kind" text NOT NULL,
	"client_label" text NOT NULL,
	"title" text NOT NULL,
	"risk" text NOT NULL,
	"reason" text NOT NULL,
	"details" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"decided_at" timestamp with time zone,
	"decided_by" text
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "shopify_changes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"shop" text NOT NULL,
	"seq" integer NOT NULL,
	"client_kind" text NOT NULL,
	"client_label" text NOT NULL,
	"agent_connection_id" uuid,
	"title" text NOT NULL,
	"reason" text NOT NULL,
	"risk" text DEFAULT 'normal' NOT NULL,
	"operation_name" text,
	"fields" text[] DEFAULT '{}'::text[] NOT NULL,
	"doc_sha256" text NOT NULL,
	"vars_sha256" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"approval" text DEFAULT 'not_required' NOT NULL,
	"approval_id" uuid,
	"request_id" text,
	"user_errors" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"entries" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"restore_of" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "shopify_stores" ADD CONSTRAINT "shopify_stores_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "shopify_agent_connections" ADD CONSTRAINT "shopify_agent_connections_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "shopify_agent_connections" ADD CONSTRAINT "shopify_agent_connections_store_id_shopify_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."shopify_stores"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "shopify_coding_tasks" ADD CONSTRAINT "shopify_coding_tasks_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "shopify_coding_tasks" ADD CONSTRAINT "shopify_coding_tasks_store_id_shopify_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."shopify_stores"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "shopify_coding_tasks" ADD CONSTRAINT "shopify_coding_tasks_claimed_by_shopify_agent_connections_id_fk" FOREIGN KEY ("claimed_by") REFERENCES "public"."shopify_agent_connections"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "shopify_approvals" ADD CONSTRAINT "shopify_approvals_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "shopify_approvals" ADD CONSTRAINT "shopify_approvals_store_id_shopify_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."shopify_stores"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "shopify_changes" ADD CONSTRAINT "shopify_changes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "shopify_changes" ADD CONSTRAINT "shopify_changes_store_id_shopify_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."shopify_stores"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "shopify_stores_user_shop_uq" ON "shopify_stores" USING btree ("user_id","shop");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "shopify_agent_token_uq" ON "shopify_agent_connections" USING btree ("token_hash");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "shopify_agent_store_idx" ON "shopify_agent_connections" USING btree ("store_id","revoked_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "shopify_tasks_store_idx" ON "shopify_coding_tasks" USING btree ("store_id","status","created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "shopify_approvals_user_idx" ON "shopify_approvals" USING btree ("user_id","status","created_at");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "shopify_changes_store_seq_uq" ON "shopify_changes" USING btree ("store_id","seq");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "shopify_changes_user_idx" ON "shopify_changes" USING btree ("user_id","created_at");
