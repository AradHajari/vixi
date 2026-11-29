-- In-app purchases (docs/runbooks/in-app-purchases.md): one row per store subscription (App Store original
-- transaction, Google Play purchase token). Website (Stripe) plans stay in "subscriptions"; the effective plan is the
-- highest entitled source across both (services/plan.ts → effectivePlanOf). IF NOT EXISTS keeps it safe to re-run.
CREATE TABLE IF NOT EXISTS "subscription_sources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"external_id" text NOT NULL,
	"product_id" text NOT NULL,
	"plan" text NOT NULL,
	"interval" text,
	"status" text NOT NULL,
	"expires_at" timestamp with time zone,
	"renews_at" timestamp with time zone,
	"cancel_at_period_end" boolean DEFAULT false NOT NULL,
	"scheduled_plan" text,
	"scheduled_at" timestamp with time zone,
	"latest_transaction_id" text,
	"linked_external_id" text,
	"sandbox" boolean DEFAULT false NOT NULL,
	"last_signed_at" timestamp with time zone,
	"raw" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "subscription_sources" ADD CONSTRAINT "subscription_sources_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "subscription_sources_external_uq" ON "subscription_sources" USING btree ("provider","external_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "subscription_sources_user_idx" ON "subscription_sources" USING btree ("user_id","provider");
