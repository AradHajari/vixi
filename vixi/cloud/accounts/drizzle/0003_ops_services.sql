CREATE TABLE "diagnostic_report" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"source" text NOT NULL,
	"instance_id" uuid,
	"status" text DEFAULT 'pending' NOT NULL,
	"object_key" text NOT NULL,
	"content_type" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"upload_token_hash" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"uploaded_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "telegram_pairing" (
	"id" text PRIMARY KEY NOT NULL,
	"poll_token_hash" text NOT NULL,
	"suggested_username" text NOT NULL,
	"bot_name" text NOT NULL,
	"status" text DEFAULT 'waiting' NOT NULL,
	"bot_user_id" text,
	"bot_username" text,
	"owner_telegram_id" text,
	"expires_at" timestamp with time zone NOT NULL,
	"claimed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "telegram_pairing_suggested_username_unique" UNIQUE("suggested_username")
);
--> statement-breakpoint
CREATE TABLE "telemetry_daily" (
	"day" text NOT NULL,
	"metric" text NOT NULL,
	"dimensions_key" text NOT NULL,
	"dimensions" jsonb NOT NULL,
	"total" bigint DEFAULT 0 NOT NULL,
	"packages" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "telemetry_package" (
	"package_id" uuid PRIMARY KEY NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "diagnostic_report" ADD CONSTRAINT "diagnostic_report_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "diagnostic_report_created_idx" ON "diagnostic_report" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "diagnostic_report_user_idx" ON "diagnostic_report" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "telegram_pairing_expires_idx" ON "telegram_pairing" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "telemetry_daily_uq" ON "telemetry_daily" USING btree ("day","metric","dimensions_key");--> statement-breakpoint
CREATE INDEX "telemetry_package_received_idx" ON "telemetry_package" USING btree ("received_at");