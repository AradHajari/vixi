-- The blobs table is the shared store's (enterprise 0021_blobs, which runs first); capture_items references it.
CREATE TABLE "capture_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"session_id" uuid NOT NULL,
	"blob_key" text NOT NULL,
	"ord" integer NOT NULL,
	"w" integer DEFAULT 0 NOT NULL,
	"h" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"consumed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "capture_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"target" jsonb NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"max_items" integer DEFAULT 30 NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"last_activity_at" timestamp with time zone NOT NULL,
	"device_hint" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "capture_items" ADD CONSTRAINT "capture_items_session_id_capture_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."capture_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "capture_items" ADD CONSTRAINT "capture_items_blob_key_blobs_key_fk" FOREIGN KEY ("blob_key") REFERENCES "public"."blobs"("key") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "capture_sessions" ADD CONSTRAINT "capture_sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "capture_items_session_idx" ON "capture_items" USING btree ("session_id","ord");--> statement-breakpoint
CREATE UNIQUE INDEX "capture_sessions_token_uq" ON "capture_sessions" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "capture_sessions_user_idx" ON "capture_sessions" USING btree ("user_id");