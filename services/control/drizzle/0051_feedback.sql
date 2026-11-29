-- Problem reports from the apps (POST /v1/feedback). user_id is null for signed-out reports; cascades on account deletion.
CREATE TABLE IF NOT EXISTS "feedback" (
	"key" text PRIMARY KEY NOT NULL,
	"id" text NOT NULL,
	"user_id" uuid,
	"kind" text DEFAULT 'problem' NOT NULL,
	"note" text NOT NULL,
	"env" jsonb NOT NULL,
	"screenshot_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "feedback" ADD CONSTRAINT "feedback_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "feedback_created_idx" ON "feedback" USING btree ("created_at");
