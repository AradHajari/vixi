-- Capacity admission queue (services/capacity.ts): a wake or first start refused because the worker is full waits in line.
ALTER TABLE "instances" ADD COLUMN "queued_at" timestamptz, ADD COLUMN "queue_seen_at" timestamptz;--> statement-breakpoint
CREATE INDEX "instances_queue_idx" ON "instances" ("queued_at") WHERE "queued_at" IS NOT NULL;
