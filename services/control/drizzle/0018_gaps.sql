-- Vixi AI for Work gaps (branch ent-gaps). Journal idx 14, when 1792400000600; 0017 (idx 13) is reserved for exposure.
-- 1. Workflow agent steps can run on the owner's own Vixi: agent_tasks.agent_id may now be any user (a teammate or a
--    person), so the FK moves from agents(user_id) to users(id). Teammate rows are unchanged.
ALTER TABLE "agent_tasks" DROP CONSTRAINT IF EXISTS "agent_tasks_agent_id_fkey";--> statement-breakpoint
ALTER TABLE "agent_tasks" ADD CONSTRAINT "agent_tasks_agent_id_users_fk" FOREIGN KEY ("agent_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
-- 2. Push tokens registered by the mobile app per device (Expo push tokens; FCM/APNs come later).
CREATE TABLE "push_tokens" (
	"device_id" uuid PRIMARY KEY REFERENCES "devices"("id") ON DELETE CASCADE,
	"user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
	"provider" text DEFAULT 'expo' NOT NULL,
	"token" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_error" text,
	CONSTRAINT "push_tokens_provider_ck" CHECK ("provider" IN ('expo'))
);--> statement-breakpoint
CREATE INDEX "push_tokens_user_idx" ON "push_tokens" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "push_tokens_token_uq" ON "push_tokens" ("token");
