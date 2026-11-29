-- Cross-device sessions: account-level chat session index reported by the instance sidecar (docs/handoffs/cross-device-contract.md).
CREATE TABLE IF NOT EXISTS "chat_sessions" (
	"user_id" uuid NOT NULL,
	"id" text NOT NULL,
	"title" text,
	"origin_kind" text DEFAULT 'cloud' NOT NULL,
	"origin_device_id" uuid,
	"origin_name" text DEFAULT 'Vixi cloud' NOT NULL,
	"origin_os" text,
	"run_state" text DEFAULT 'idle' NOT NULL,
	"run_id" text,
	"last_seq" bigint DEFAULT 0 NOT NULL,
	"last_active" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chat_sessions_user_id_id_pk" PRIMARY KEY("user_id","id")
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "chat_sessions" ADD CONSTRAINT "chat_sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "chat_sessions_user_active_idx" ON "chat_sessions" USING btree ("user_id","last_active");
