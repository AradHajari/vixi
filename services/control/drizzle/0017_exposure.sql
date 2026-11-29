-- Vixi AI for Work E1.7 (docs/enterprise/CONTRACT.md §1.4 "exposure_findings"): the table itself shipped in 0013; this adds
-- what the scanner and one-click fixes need (dedupe across re-scans, fix/ignore bookkeeping, severity check) and the
-- E1.2 webhook state on sources. Hand-written. Journal idx 13, `when` 1792400000500 (idx 11/12 = 0015/0016 elsewhere).
ALTER TABLE "exposure_findings" ADD COLUMN "provider" text;--> statement-breakpoint
ALTER TABLE "exposure_findings" ADD COLUMN "fingerprint" text;--> statement-breakpoint
ALTER TABLE "exposure_findings" ADD COLUMN "last_seen_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "exposure_findings" ADD COLUMN "fix" jsonb;--> statement-breakpoint
ALTER TABLE "exposure_findings" ADD COLUMN "fixed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "exposure_findings" ADD COLUMN "fixed_by" uuid REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "exposure_findings" ADD COLUMN "ignored_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "exposure_findings" ADD COLUMN "ignored_by" uuid REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "exposure_findings" ADD CONSTRAINT "exposure_findings_severity_ck" CHECK ("severity" IN ('low','medium','high','critical'));--> statement-breakpoint
CREATE UNIQUE INDEX "exposure_findings_fp_idx" ON "exposure_findings" USING btree ("org_id","source_id","fingerprint");--> statement-breakpoint
CREATE INDEX "exposure_findings_source_idx" ON "exposure_findings" USING btree ("source_id","status");--> statement-breakpoint
ALTER TABLE "sources" ADD COLUMN "webhook" jsonb;--> statement-breakpoint
ALTER TABLE "sources" ADD COLUMN "exposure_only" boolean DEFAULT false NOT NULL;
