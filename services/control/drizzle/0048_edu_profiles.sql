CREATE TABLE "edu_profiles" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"role" text,
	"level" text,
	"subjects" text[] DEFAULT '{}'::text[] NOT NULL,
	"under13" boolean DEFAULT false NOT NULL,
	"onboarded_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "edu_profiles" ADD CONSTRAINT "edu_profiles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
