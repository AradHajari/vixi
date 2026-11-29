-- Connector request hub (REBUILD-PLAN §2.2): services users ask Vixi to integrate; one row per (user, service).
CREATE TABLE IF NOT EXISTS "connector_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"service" text NOT NULL,
	"url" text,
	"reason" text NOT NULL,
	"status" text DEFAULT 'requested' NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "connector_requests" ADD CONSTRAINT "connector_requests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "connector_requests_user_service_idx" ON "connector_requests" USING btree ("user_id","service");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "connector_requests_service_idx" ON "connector_requests" USING btree ("service");
