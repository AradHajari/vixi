CREATE TABLE "approval_action_token" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"approval_id" uuid NOT NULL,
	"device_id" uuid,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "approval_request" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"agent_kind" text NOT NULL,
	"agent_ref" text NOT NULL,
	"agent_label" text NOT NULL,
	"request_id" text NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"detail" text,
	"choices" jsonb,
	"risk" text DEFAULT 'normal' NOT NULL,
	"complete" boolean DEFAULT true NOT NULL,
	"url" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"choice" text,
	"reply_text" text,
	"decided_via" text,
	"decided_device_id" uuid,
	"delivered_at" timestamp with time zone,
	"outcome" text,
	"expires_at" timestamp with time zone NOT NULL,
	"resolved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "notification_prefs" (
	"user_id" text PRIMARY KEY NOT NULL,
	"quiet_enabled" boolean DEFAULT false NOT NULL,
	"quiet_start" integer DEFAULT 1320 NOT NULL,
	"quiet_end" integer DEFAULT 420 NOT NULL,
	"quiet_includes_approvals" boolean DEFAULT false NOT NULL,
	"time_zone" text DEFAULT 'UTC' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "approval_action_token" ADD CONSTRAINT "approval_action_token_approval_id_approval_request_id_fk" FOREIGN KEY ("approval_id") REFERENCES "public"."approval_request"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_request" ADD CONSTRAINT "approval_request_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_prefs" ADD CONSTRAINT "notification_prefs_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "approval_action_token_approval_idx" ON "approval_action_token" USING btree ("approval_id");--> statement-breakpoint
CREATE UNIQUE INDEX "approval_request_agent_req_uq" ON "approval_request" USING btree ("user_id","agent_ref","request_id");--> statement-breakpoint
CREATE INDEX "approval_request_user_status_idx" ON "approval_request" USING btree ("user_id","status","expires_at");--> statement-breakpoint
CREATE INDEX "approval_request_agent_idx" ON "approval_request" USING btree ("agent_ref","status");