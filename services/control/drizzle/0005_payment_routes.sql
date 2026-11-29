ALTER TABLE "ledger" ADD COLUMN "route" text;--> statement-breakpoint
ALTER TABLE "mandates" ADD COLUMN "routes" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "mandates" ADD COLUMN "route" text;--> statement-breakpoint
ALTER TABLE "mandates" ADD COLUMN "route_reference" text;--> statement-breakpoint
ALTER TABLE "mandates" ADD COLUMN "verified_by" text;--> statement-breakpoint
ALTER TABLE "mandates" ADD COLUMN "token_id" text;--> statement-breakpoint
ALTER TABLE "mandates" ADD COLUMN "completed_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "mandates_token_uq" ON "mandates" USING btree ("token_id");--> statement-breakpoint
CREATE UNIQUE INDEX "mandates_route_reference_uq" ON "mandates" USING btree ("user_id","route","route_reference") WHERE "mandates"."route_reference" is not null;