-- Vixi AI for Work E3.7/E3.8: Microsoft Teams and Google Chat app installs + user map, and the meeting teammate.
-- Journal idx 15, when 1792400000700.
CREATE TABLE "chat_installs" (
	"platform" text NOT NULL,
	"external_id" text NOT NULL,
	"org_id" uuid NOT NULL REFERENCES "orgs"("id") ON DELETE CASCADE,
	"connection_id" uuid NOT NULL REFERENCES "org_connections"("id") ON DELETE CASCADE,
	"name" text,
	"service_url" text,
	"customer_id" text,
	"status" text DEFAULT 'active' NOT NULL,
	"installed_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
	"disabled_reason" text,
	"disabled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	PRIMARY KEY ("platform", "external_id")
);--> statement-breakpoint
CREATE INDEX "chat_installs_org_idx" ON "chat_installs" ("org_id", "platform");--> statement-breakpoint
CREATE UNIQUE INDEX "chat_installs_teams_org_active_uq" ON "chat_installs" ("org_id") WHERE "status" = 'active' AND "platform" = 'teams';--> statement-breakpoint
CREATE TABLE "chat_users" (
	"platform" text NOT NULL,
	"org_id" uuid NOT NULL REFERENCES "orgs"("id") ON DELETE CASCADE,
	"chat_user_id" text NOT NULL,
	"platform_user_id" text,
	"user_id" uuid REFERENCES "users"("id") ON DELETE CASCADE,
	"email" text,
	"is_bot" boolean DEFAULT false NOT NULL,
	"external" boolean DEFAULT false NOT NULL,
	"dm_ref" jsonb,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	PRIMARY KEY ("platform", "org_id", "chat_user_id")
);--> statement-breakpoint
CREATE INDEX "chat_users_user_idx" ON "chat_users" ("platform", "user_id");--> statement-breakpoint
CREATE TABLE "meeting_bots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL REFERENCES "orgs"("id") ON DELETE CASCADE,
	"requested_by" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
	"agent_id" uuid REFERENCES "users"("id") ON DELETE SET NULL,
	"provider" text DEFAULT 'recall' NOT NULL,
	"provider_bot_id" text,
	"meeting_url" text NOT NULL,
	"platform" text DEFAULT 'other' NOT NULL,
	"title" text,
	"bot_name" text NOT NULL,
	"status" text DEFAULT 'scheduled' NOT NULL,
	"source" text DEFAULT 'manual' NOT NULL,
	"join_at" timestamp with time zone,
	"space_id" uuid REFERENCES "spaces"("id") ON DELETE SET NULL,
	"organizer_id" uuid REFERENCES "users"("id") ON DELETE SET NULL,
	"organizer_email" text,
	"attendees" text[] DEFAULT '{}' NOT NULL,
	"calendar_event_id" text,
	"notes" jsonb,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX "meeting_bots_provider_uq" ON "meeting_bots" ("provider", "provider_bot_id") WHERE "provider_bot_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "meeting_bots_calendar_uq" ON "meeting_bots" ("org_id", "requested_by", "calendar_event_id") WHERE "calendar_event_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "meeting_bots_org_idx" ON "meeting_bots" ("org_id", "created_at");--> statement-breakpoint
CREATE TABLE "meeting_prefs" (
	"user_id" uuid PRIMARY KEY REFERENCES "users"("id") ON DELETE CASCADE,
	"org_id" uuid NOT NULL REFERENCES "orgs"("id") ON DELETE CASCADE,
	"auto_join" boolean DEFAULT false NOT NULL,
	"space_id" uuid REFERENCES "spaces"("id") ON DELETE SET NULL,
	"agent_id" uuid REFERENCES "users"("id") ON DELETE SET NULL,
	"tracker" jsonb,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
