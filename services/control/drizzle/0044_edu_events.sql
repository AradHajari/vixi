CREATE TABLE "edu_events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"class_id" uuid,
	"set_id" uuid,
	"kind" text NOT NULL,
	"topic_key" text,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "edu_events" ADD CONSTRAINT "edu_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "edu_events_class_at_idx" ON "edu_events" USING btree ("class_id","at");--> statement-breakpoint
CREATE INDEX "edu_events_user_at_idx" ON "edu_events" USING btree ("user_id","at");