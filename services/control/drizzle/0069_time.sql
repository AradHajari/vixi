-- Calendar, Todos and Automations (docs/TIME.md §2). Hand-written, additive only. Schema: src/db/time-schema.ts.
CREATE TABLE IF NOT EXISTS "cal_accounts" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "provider" text NOT NULL,
  "connection_id" text,
  "key" text DEFAULT '' NOT NULL,
  "account_label" text DEFAULT '' NOT NULL,
  "status" text DEFAULT 'ok' NOT NULL,
  "error" text,
  "config" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "last_sync_at" timestamp with time zone,
  "last_full_sync_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "cal_accounts_user_provider_key_uq" ON "cal_accounts" ("user_id","provider","key");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "cal_calendars" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "account_id" uuid NOT NULL REFERENCES "cal_accounts"("id") ON DELETE CASCADE,
  "provider_calendar_id" text NOT NULL,
  "name" text NOT NULL,
  "color" text DEFAULT '#4f7cff' NOT NULL,
  "tz" text,
  "access" text DEFAULT 'owner' NOT NULL,
  "kind" text DEFAULT 'regular' NOT NULL,
  "is_primary" boolean DEFAULT false NOT NULL,
  "visible" boolean DEFAULT true NOT NULL,
  "is_default_for_new" boolean DEFAULT false NOT NULL,
  "sync_token" text,
  "delta_link" text,
  "sync_window_end" timestamp with time zone,
  "last_sync_at" timestamp with time zone,
  "sync_error" text,
  "deleted_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "cal_calendars_account_pid_uq" ON "cal_calendars" ("account_id","provider_calendar_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "cal_calendars_user_idx" ON "cal_calendars" ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "cal_calendars_one_default_uq" ON "cal_calendars" ("user_id") WHERE "is_default_for_new" AND "deleted_at" IS NULL;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "cal_events" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "calendar_id" uuid NOT NULL REFERENCES "cal_calendars"("id") ON DELETE CASCADE,
  "provider_event_id" text,
  "ical_uid" text,
  "etag" text,
  "html_link" text,
  "title" text DEFAULT '' NOT NULL,
  "notes" text,
  "location" text,
  "conference_url" text,
  "start_at" timestamp with time zone NOT NULL,
  "end_at" timestamp with time zone NOT NULL,
  "all_day" boolean DEFAULT false NOT NULL,
  "start_date" date,
  "end_date" date,
  "tz" text,
  "rrule" text[],
  "recurring_event_id" uuid,
  "series_provider_id" text,
  "original_start" timestamp with time zone,
  "status" text DEFAULT 'confirmed' NOT NULL,
  "attendees" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "organizer" jsonb,
  "my_response" text,
  "reminders" jsonb,
  "visibility" text,
  "transparency" text,
  "color" text,
  "source" text DEFAULT 'provider' NOT NULL,
  "created_by_session" text,
  "todo_id" uuid,
  "sync_state" text DEFAULT 'synced' NOT NULL,
  "sync_error" text,
  "provider_updated_at" timestamp with time zone,
  "raw" jsonb,
  "deleted_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "cal_events_cal_pid_uq" ON "cal_events" ("calendar_id","provider_event_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "cal_events_user_start_idx" ON "cal_events" ("user_id","start_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "cal_events_recurring_idx" ON "cal_events" ("recurring_event_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "cal_events_series_idx" ON "cal_events" ("calendar_id","series_provider_id");--> statement-breakpoint
CREATE EXTENSION IF NOT EXISTS btree_gist;--> statement-breakpoint
-- Range listing (read.ts listEvents): one user's live single events overlapping a window. Closed '[]' so zero-length
-- events still match; the query re-checks the exact bounds.
CREATE INDEX IF NOT EXISTS "cal_events_user_range_gist" ON "cal_events" USING gist ("user_id", tstzrange("start_at","end_at",'[]')) WHERE "deleted_at" IS NULL AND "rrule" IS NULL;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "cal_channels" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "account_id" uuid NOT NULL REFERENCES "cal_accounts"("id") ON DELETE CASCADE,
  "calendar_id" uuid REFERENCES "cal_calendars"("id") ON DELETE CASCADE,
  "provider" text NOT NULL,
  "channel_id" text NOT NULL,
  "resource_id" text,
  "token_hash" text NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "renewed_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "cal_channels_channel_uq" ON "cal_channels" ("channel_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "cal_channels_expires_idx" ON "cal_channels" ("expires_at");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "cal_outbox" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "event_id" uuid NOT NULL,
  "op" text NOT NULL,
  "payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "attempts" integer DEFAULT 0 NOT NULL,
  "next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
  "last_error" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "cal_outbox_due_idx" ON "cal_outbox" ("next_attempt_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "cal_outbox_event_idx" ON "cal_outbox" ("event_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "changes" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "entity" text NOT NULL,
  "entity_id" text NOT NULL,
  "op" text DEFAULT 'update' NOT NULL,
  "actor" text NOT NULL,
  "session_id" text,
  "summary" text DEFAULT '' NOT NULL,
  "before" jsonb,
  "after" jsonb,
  "undone_at" timestamp with time zone,
  "seq" bigserial NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "changes_user_idx" ON "changes" ("user_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "changes_entity_idx" ON "changes" ("entity","entity_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "time_settings" (
  "user_id" uuid PRIMARY KEY NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "data" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "todo_lists" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "name" text NOT NULL,
  "color" text,
  "provider" text DEFAULT 'vixi' NOT NULL,
  "connection_id" text,
  "provider_list_id" text,
  "sync_cursor" text,
  "sync_state" text DEFAULT 'synced' NOT NULL,
  "is_default" boolean DEFAULT false NOT NULL,
  "visible" boolean DEFAULT true NOT NULL,
  "sort_key" text,
  "deleted_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "todo_lists_user_idx" ON "todo_lists" ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "todo_lists_provider_uq" ON "todo_lists" ("user_id","provider","provider_list_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "todos" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "list_id" uuid NOT NULL REFERENCES "todo_lists"("id") ON DELETE CASCADE,
  "title" text NOT NULL,
  "notes" text,
  "due_date" date,
  "due_at" timestamp with time zone,
  "planned_for" date,
  "scheduled_event_id" uuid,
  "priority" smallint DEFAULT 0 NOT NULL,
  "done_at" timestamp with time zone,
  "sort_key" text DEFAULT 'a0' NOT NULL,
  "parent_id" uuid,
  "recurrence" text,
  "assignee" text DEFAULT 'me' NOT NULL,
  "automation_id" uuid,
  "session_id" text,
  "run_status" text,
  "source_session_id" text,
  "member_id" text,
  "carried_over" boolean DEFAULT false NOT NULL,
  "provider_task_id" text,
  "etag" text,
  "sync_state" text DEFAULT 'synced' NOT NULL,
  "created_by" text DEFAULT 'user' NOT NULL,
  "deleted_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "todos_user_idx" ON "todos" ("user_id","done_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "todos_list_idx" ON "todos" ("list_id","sort_key");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "todos_planned_idx" ON "todos" ("user_id","planned_for");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "todos_list_provider_uq" ON "todos" ("list_id","provider_task_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "automations" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "name" text NOT NULL,
  "icon" text,
  "kind" text NOT NULL,
  "trigger" jsonb NOT NULL,
  "action" jsonb NOT NULL,
  "state" text DEFAULT 'active' NOT NULL,
  "tz" text,
  "show_on_calendar" boolean DEFAULT false NOT NULL,
  "calendar_color" text,
  "next_run_at" timestamp with time zone,
  "last_run_at" timestamp with time zone,
  "last_status" text,
  "last_summary" text,
  "run_count" integer DEFAULT 0 NOT NULL,
  "max_runs" integer,
  "ends_at" timestamp with time zone,
  "cooldown_min" integer DEFAULT 0 NOT NULL,
  "daily_cap" integer,
  "quiet" boolean DEFAULT true NOT NULL,
  "created_by" text DEFAULT 'user' NOT NULL,
  "source_session_id" text,
  "member_id" text,
  "legacy_job_id" text,
  "secret_hash" text,
  "error" text,
  "deleted_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "automations_user_idx" ON "automations" ("user_id","state");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "automations_next_idx" ON "automations" ("next_run_at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "automations_legacy_uq" ON "automations" ("user_id","legacy_job_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "automation_runs" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "automation_id" uuid NOT NULL REFERENCES "automations"("id") ON DELETE CASCADE,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "scheduled_for" timestamp with time zone,
  "fired_at" timestamp with time zone,
  "reason" jsonb,
  "dedupe_key" text NOT NULL,
  "session_id" text,
  "swarm_run_id" text,
  "member_id" text,
  "status" text DEFAULT 'queued' NOT NULL,
  "attempts" integer DEFAULT 0 NOT NULL,
  "summary" text,
  "error" text,
  "cost_cents" integer,
  "finished_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "automation_runs_dedupe_uq" ON "automation_runs" ("dedupe_key");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "automation_runs_auto_idx" ON "automation_runs" ("automation_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "automation_runs_user_idx" ON "automation_runs" ("user_id","status");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "condition_state" (
  "automation_id" uuid NOT NULL REFERENCES "automations"("id") ON DELETE CASCADE,
  "key" text DEFAULT '' NOT NULL,
  "cursor" text,
  "last_checked_at" timestamp with time zone,
  "next_check_at" timestamp with time zone,
  "last_value_hash" text,
  "failures" integer DEFAULT 0 NOT NULL,
  "data" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  PRIMARY KEY ("automation_id","key")
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "condition_state_next_idx" ON "condition_state" ("next_check_at");

--> statement-breakpoint
-- Phones that schedule calendar event reminders themselves (lane F: Expo + Capacitor, next 48 h) set
-- localEventReminders at push-token registration; the server's event_reminder push skips those devices.
ALTER TABLE "push_tokens" ADD COLUMN IF NOT EXISTS "local_event_reminders" boolean NOT NULL DEFAULT false;
