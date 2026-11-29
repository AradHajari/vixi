-- Settings → Usage (docs/BILLING.md "Usage and cost"): every metered charge per person, the source of the Usage page.
-- usage_events: one row per charge. Model calls are copied from LiteLLM's spend logs by the `usage-sync` job (id
-- "litellm:<request_id>", so a re-read never doubles a row); costs are USD micros computed from exact tokens
-- (services/model-costs.ts), LiteLLM's own `spend` only for a model our table doesn't price. `category` is what the
-- row is known to be when written (images, files = embeddings, chat = any other model call); a chat call is refined
-- at read time to helpers / automations from usage_sessions and automation_runs (a helper reported after its calls
-- were copied still counts as a helper).
CREATE TABLE IF NOT EXISTS "usage_events" (
  "id" text PRIMARY KEY NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "occurred_at" timestamp with time zone NOT NULL,
  "category" text NOT NULL,
  "tier" text NOT NULL DEFAULT 'other',
  "session_id" text,
  "requests" integer NOT NULL DEFAULT 1,
  "input_tokens" bigint NOT NULL DEFAULT 0,
  "output_tokens" bigint NOT NULL DEFAULT 0,
  "cache_read_tokens" bigint NOT NULL DEFAULT 0,
  "cache_write_tokens" bigint NOT NULL DEFAULT 0,
  "units" integer NOT NULL DEFAULT 0,
  "cost_micros" bigint NOT NULL DEFAULT 0,
  "source" text NOT NULL DEFAULT 'litellm',
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "usage_events_user_time_idx" ON "usage_events" ("user_id", "occurred_at");--> statement-breakpoint
-- Sessions that are not ordinary chats, as the instance reports them (a swarm helper's child session).
CREATE TABLE IF NOT EXISTS "usage_sessions" (
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "session_id" text NOT NULL,
  "kind" text NOT NULL,
  "parent_session_id" text,
  "run_id" text,
  "label" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "usage_sessions_pk" PRIMARY KEY ("user_id", "session_id")
);--> statement-breakpoint
-- Where the copy from each source got to (the job re-reads from the day of the cursor: LiteLLM filters by day).
CREATE TABLE IF NOT EXISTS "usage_sync" (
  "source" text PRIMARY KEY NOT NULL,
  "cursor" timestamp with time zone NOT NULL,
  "synced_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "automation_runs_session_idx" ON "automation_runs" ("user_id", "session_id") WHERE "session_id" IS NOT NULL;
