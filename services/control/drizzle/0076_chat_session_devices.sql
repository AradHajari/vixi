-- Multi-device sessions (docs/handoffs/devices-live-contract.md B): the devices each chat uses, as the instance reports
-- them ([{deviceId, state, isDefault, lastUsedAt}]), and every device id ever connected (GET /v1/sessions?device=).
ALTER TABLE "chat_sessions" ADD COLUMN IF NOT EXISTS "devices" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "chat_sessions" ADD COLUMN IF NOT EXISTS "device_ids" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "chat_sessions_device_ids_gin" ON "chat_sessions" USING gin ("device_ids");
