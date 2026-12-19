CREATE TABLE "store_account" (
	"user_id" text PRIMARY KEY NOT NULL,
	"account_token" uuid DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "store_account_account_token_unique" UNIQUE("account_token")
);
--> statement-breakpoint
CREATE TABLE "store_notification" (
	"store" text NOT NULL,
	"id" text NOT NULL,
	"type" text NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "store_notification_store_id_pk" PRIMARY KEY("store","id")
);
--> statement-breakpoint
CREATE TABLE "store_subscription" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"store" text NOT NULL,
	"store_id" text NOT NULL,
	"user_id" text NOT NULL,
	"product_id" text NOT NULL,
	"plan" text NOT NULL,
	"interval" text NOT NULL,
	"status" text NOT NULL,
	"expires_at" timestamp with time zone,
	"auto_renew" boolean DEFAULT false NOT NULL,
	"environment" text NOT NULL,
	"latest_transaction_id" text,
	"purchased_at" timestamp with time zone,
	"state_at" bigint DEFAULT 0 NOT NULL,
	"superseded_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "store_account" ADD CONSTRAINT "store_account_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_subscription" ADD CONSTRAINT "store_subscription_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "store_subscription_store_id_uq" ON "store_subscription" USING btree ("store","store_id");--> statement-breakpoint
CREATE INDEX "store_subscription_user_idx" ON "store_subscription" USING btree ("user_id");