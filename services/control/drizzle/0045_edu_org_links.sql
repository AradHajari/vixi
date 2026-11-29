-- Education ↔ enterprise links (docs/education/CONTRACT.md §1.6). orgs/memberships columns are untouched.
-- Dangling ids from before enterprise landed are cleared first so the FKs can be added.
UPDATE "classes" SET "org_id" = NULL WHERE "org_id" IS NOT NULL AND "org_id" NOT IN (SELECT "id" FROM "orgs");--> statement-breakpoint
UPDATE "classes" SET "space_id" = NULL WHERE "space_id" IS NOT NULL AND "space_id" NOT IN (SELECT "id" FROM "spaces");--> statement-breakpoint
UPDATE "study_sets" SET "org_id" = NULL WHERE "org_id" IS NOT NULL AND "org_id" NOT IN (SELECT "id" FROM "orgs");--> statement-breakpoint
ALTER TABLE "classes" ADD CONSTRAINT "classes_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "classes" ADD CONSTRAINT "classes_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "study_sets" ADD CONSTRAINT "study_sets_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "classes_org_idx" ON "classes" USING btree ("org_id") WHERE "org_id" IS NOT NULL;--> statement-breakpoint
-- Class space roster mirror: the org group whose members are the class's active members.
ALTER TABLE "classes" ADD COLUMN "group_id" uuid;--> statement-breakpoint
ALTER TABLE "classes" ADD CONSTRAINT "classes_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
-- Published class material indexed into the class space (knowledge documents row).
ALTER TABLE "class_materials" ADD COLUMN "document_id" uuid;--> statement-breakpoint
ALTER TABLE "class_materials" ADD CONSTRAINT "class_materials_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
UPDATE "class_materials" SET "source_id" = NULL WHERE "source_id" IS NOT NULL AND "source_id" NOT IN (SELECT "id" FROM "sources");--> statement-breakpoint
ALTER TABLE "class_materials" ADD CONSTRAINT "class_materials_source_id_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."sources"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
-- Guardians: school scope, emailed verification token, weekly digest bookkeeping.
ALTER TABLE "guardian_links" ADD COLUMN "org_id" uuid;--> statement-breakpoint
ALTER TABLE "guardian_links" ADD COLUMN "token_hash" text;--> statement-breakpoint
ALTER TABLE "guardian_links" ADD COLUMN "token_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "guardian_links" ADD COLUMN "last_digest_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "guardian_links" ADD CONSTRAINT "guardian_links_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "guardian_links_token_uq" ON "guardian_links" USING btree ("token_hash") WHERE "token_hash" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "guardian_links_pair_uq" ON "guardian_links" USING btree ("student_user_id", lower("guardian_email"));--> statement-breakpoint
CREATE INDEX "guardian_links_org_idx" ON "guardian_links" USING btree ("org_id");--> statement-breakpoint
-- Per-school student flags (never on memberships): under-13 accounts get the content filter and no web browsing.
CREATE TABLE "edu_student_flags" (
	"org_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"under13" boolean DEFAULT false NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "edu_student_flags_org_id_user_id_pk" PRIMARY KEY("org_id","user_id")
);--> statement-breakpoint
ALTER TABLE "edu_student_flags" ADD CONSTRAINT "edu_student_flags_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "edu_student_flags" ADD CONSTRAINT "edu_student_flags_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "edu_student_flags" ADD CONSTRAINT "edu_student_flags_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
