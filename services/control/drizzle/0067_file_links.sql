-- Public file links (docs/FILES.md §6): token hash → owner + file id, with expiry and revoke. Bytes stay on the instance.
CREATE TABLE IF NOT EXISTS "file_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"file_id" text NOT NULL,
	"token_hash" text NOT NULL,
	"name" text NOT NULL,
	"size" bigint DEFAULT 0 NOT NULL,
	"mime" text NOT NULL,
	"kind" text NOT NULL,
	"has_thumb" boolean DEFAULT false NOT NULL,
	"created_by" text NOT NULL,
	"session_id" text,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"revoke_reason" text,
	"opens" integer DEFAULT 0 NOT NULL,
	"last_opened_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "file_links" ADD CONSTRAINT "file_links_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "file_links_token_uq" ON "file_links" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "file_links_user_file_idx" ON "file_links" USING btree ("user_id","file_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "file_links_expires_idx" ON "file_links" USING btree ("expires_at");
