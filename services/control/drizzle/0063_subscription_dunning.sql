-- Failed renewals (docs/BILLING.md "Failed payments"): when the subscription first went past_due (our grace clock),
-- whether next_payment_attempt is our own retry (else the processor's), and why an ended subscription ended
-- (payment_failed | canceled). Idempotent, so it can be renumbered/re-stamped safely if another branch's migration has
-- to be ordered before it at merge time (drizzle only runs migrations newer than the last applied one).
ALTER TABLE "subscriptions" ADD COLUMN IF NOT EXISTS "past_due_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN IF NOT EXISTS "next_attempt_ours" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN IF NOT EXISTS "end_reason" text;--> statement-breakpoint
ALTER TABLE "subscriptions" DROP CONSTRAINT IF EXISTS "subscriptions_end_reason_ck";--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_end_reason_ck" CHECK ("end_reason" IS NULL OR "end_reason" IN ('payment_failed', 'canceled'));
