-- Personal grading batches (contract §2.9): an assignment may exist without a class, owned by created_by.
ALTER TABLE "assignments" ALTER COLUMN "class_id" DROP NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "assignments_personal_idx" ON "assignments" USING btree ("created_by","created_at") WHERE "assignments"."class_id" is null;
