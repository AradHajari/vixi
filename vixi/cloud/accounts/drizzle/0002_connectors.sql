CREATE TABLE "connector_account" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"connector" text NOT NULL,
	"provider" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"status_reason" text,
	"label" text NOT NULL,
	"alias" text,
	"disabled" boolean DEFAULT false NOT NULL,
	"provider_account_id" text,
	"scopes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"tokens_encrypted" text,
	"connected_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "connector_auth_request" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"state_hash" text NOT NULL,
	"connection_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"code_verifier_encrypted" text NOT NULL,
	"return_to" text,
	"op" text,
	"initiator" text,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "connector_auth_request_state_hash_unique" UNIQUE("state_hash")
);
--> statement-breakpoint
CREATE TABLE "connector_policy" (
	"user_id" text PRIMARY KEY NOT NULL,
	"body" jsonb NOT NULL,
	"revision" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "connector_account" ADD CONSTRAINT "connector_account_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connector_auth_request" ADD CONSTRAINT "connector_auth_request_connection_id_connector_account_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."connector_account"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connector_auth_request" ADD CONSTRAINT "connector_auth_request_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connector_policy" ADD CONSTRAINT "connector_policy_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "connector_account_user_idx" ON "connector_account" USING btree ("user_id","connector");--> statement-breakpoint
CREATE UNIQUE INDEX "connector_account_alias_uq" ON "connector_account" USING btree ("user_id","connector","alias") WHERE "connector_account"."alias" is not null and "connector_account"."disabled" = false;--> statement-breakpoint
CREATE INDEX "connector_auth_request_connection_idx" ON "connector_auth_request" USING btree ("connection_id");