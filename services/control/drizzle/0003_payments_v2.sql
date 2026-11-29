CREATE TABLE "passkeys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"credential_id" text NOT NULL,
	"public_key" text NOT NULL,
	"counter" bigint DEFAULT 0 NOT NULL,
	"transports" jsonb,
	"name" text NOT NULL,
	"backed_up" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "payment_customers" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"processor" text NOT NULL,
	"customer_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "payment_methods" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"processor" text NOT NULL,
	"processor_method_id" text NOT NULL,
	"brand" text NOT NULL,
	"last4" text NOT NULL,
	"exp_month" integer,
	"exp_year" integer,
	"wallet" text,
	"fingerprint" text,
	"is_default" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "processor_events" (
	"id" text PRIMARY KEY NOT NULL,
	"type" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "payment_public_key" text;--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "payment_key_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ledger" ADD COLUMN "kind" text DEFAULT 'capture' NOT NULL;--> statement-breakpoint
ALTER TABLE "ledger" ADD COLUMN "amount_minor" bigint;--> statement-breakpoint
ALTER TABLE "mandates" ADD COLUMN "session_id" text;--> statement-breakpoint
ALTER TABLE "mandates" ADD COLUMN "tool_call_id" text;--> statement-breakpoint
ALTER TABLE "mandates" ADD COLUMN "merchant_domain" text;--> statement-breakpoint
ALTER TABLE "mandates" ADD COLUMN "amount_minor" bigint;--> statement-breakpoint
ALTER TABLE "mandates" ADD COLUMN "new_merchant" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "mandates" ADD COLUMN "cap_currency" text;--> statement-breakpoint
ALTER TABLE "mandates" ADD COLUMN "cap_amount_minor" bigint;--> statement-breakpoint
ALTER TABLE "mandates" ADD COLUMN "fx_rate" double precision;--> statement-breakpoint
ALTER TABLE "mandates" ADD COLUMN "payment_method_id" uuid;--> statement-breakpoint
ALTER TABLE "mandates" ADD COLUMN "approval_hash" text;--> statement-breakpoint
ALTER TABLE "mandates" ADD COLUMN "approved_via" text;--> statement-breakpoint
ALTER TABLE "mandates" ADD COLUMN "passkey_id" uuid;--> statement-breakpoint
ALTER TABLE "mandates" ADD COLUMN "processor" text;--> statement-breakpoint
ALTER TABLE "mandates" ADD COLUMN "processor_payment_id" text;--> statement-breakpoint
ALTER TABLE "mandates" ADD COLUMN "amount_authorized_minor" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "mandates" ADD COLUMN "amount_captured_minor" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "mandates" ADD COLUMN "amount_refunded_minor" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "mandates" ADD COLUMN "receipt_url" text;--> statement-breakpoint
ALTER TABLE "mandates" ADD COLUMN "failure_reason" text;--> statement-breakpoint
ALTER TABLE "mandates" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "passkeys" ADD CONSTRAINT "passkeys_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_customers" ADD CONSTRAINT "payment_customers_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_methods" ADD CONSTRAINT "payment_methods_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "passkeys_user_idx" ON "passkeys" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "passkeys_credential_uq" ON "passkeys" USING btree ("credential_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payment_customers_customer_uq" ON "payment_customers" USING btree ("processor","customer_id");--> statement-breakpoint
CREATE INDEX "payment_methods_user_idx" ON "payment_methods" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payment_methods_processor_uq" ON "payment_methods" USING btree ("processor","processor_method_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ledger_reference_uq" ON "ledger" USING btree ("kind","reference");--> statement-breakpoint
CREATE INDEX "mandates_status_idx" ON "mandates" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "mandates_processor_payment_uq" ON "mandates" USING btree ("processor_payment_id");--> statement-breakpoint
-- Backfill v1 rows (float major units, string items, v1 statuses) before dropping the float columns.
UPDATE "mandates" SET "amount_minor" = round("amount" * 100)::bigint, "cap_currency" = "currency", "cap_amount_minor" = round("amount" * 100)::bigint,
  "items" = COALESCE((SELECT jsonb_agg(jsonb_build_object('name', left(x #>> '{}', 200), 'quantity', 1, 'unitAmountMinor', NULL)) FROM jsonb_array_elements("items") x), '[]'::jsonb),
  "status" = CASE "status" WHEN 'signed' THEN 'expired' WHEN 'used' THEN 'succeeded' ELSE "status" END,
  "amount_captured_minor" = CASE WHEN "status" = 'used' THEN round("amount" * 100)::bigint ELSE 0 END,
  "updated_at" = "created_at";--> statement-breakpoint
UPDATE "ledger" SET "amount_minor" = round("amount" * 100)::bigint, "kind" = 'legacy';--> statement-breakpoint
ALTER TABLE "ledger" ALTER COLUMN "amount_minor" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "mandates" ALTER COLUMN "amount_minor" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "mandates" ALTER COLUMN "cap_currency" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "mandates" ALTER COLUMN "cap_amount_minor" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "ledger" DROP COLUMN "amount";--> statement-breakpoint
ALTER TABLE "mandates" DROP COLUMN "amount";--> statement-breakpoint
-- Append-only money journal and audit trail. Account purge (future) must SET LOCAL hermes.allow_purge = 'on'.
CREATE OR REPLACE FUNCTION hermes_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('hermes.allow_purge', true) = 'on' THEN RETURN OLD; END IF;
  RAISE EXCEPTION '% is append-only (% refused)', TG_TABLE_NAME, TG_OP USING ERRCODE = 'insufficient_privilege';
END $$;--> statement-breakpoint
CREATE TRIGGER ledger_append_only BEFORE UPDATE OR DELETE ON "ledger" FOR EACH ROW EXECUTE FUNCTION hermes_append_only();--> statement-breakpoint
CREATE TRIGGER audit_append_only BEFORE UPDATE OR DELETE ON "audit" FOR EACH ROW EXECUTE FUNCTION hermes_append_only();