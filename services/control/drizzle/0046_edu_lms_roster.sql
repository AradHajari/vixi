CREATE TABLE "lms_roster" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"class_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"lms_user_id" text NOT NULL,
	"email" text,
	"name" text DEFAULT '' NOT NULL,
	"user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "card_states" ADD COLUMN "step" smallint;--> statement-breakpoint
ALTER TABLE "lms_roster" ADD CONSTRAINT "lms_roster_class_id_classes_id_fk" FOREIGN KEY ("class_id") REFERENCES "public"."classes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lms_roster" ADD CONSTRAINT "lms_roster_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "lms_roster_class_user_uq" ON "lms_roster" USING btree ("class_id","lms_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "submissions_lms_uq" ON "submissions" USING btree ("assignment_id","lms_submission_id") WHERE "submissions"."lms_submission_id" is not null;