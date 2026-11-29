-- Vixi AI for Work E0.5: native SSO (OIDC + SAML), JIT linking and SCIM 2.0.
-- An org may use SCIM without SSO, so org_sso.kind becomes nullable.
ALTER TABLE "org_sso" ALTER COLUMN "kind" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "org_sso" ADD COLUMN "scim_token_created_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "org_sso_scim_token_uq" ON "org_sso" ("scim_token_hash") WHERE "scim_token_hash" IS NOT NULL;--> statement-breakpoint
-- Stable IdP subject (OIDC sub / SAML NameID) per org, so a renamed email still maps to the same person.
CREATE TABLE "sso_identities" (
	"org_id" uuid NOT NULL REFERENCES "orgs"("id") ON DELETE CASCADE,
	"subject" text NOT NULL,
	"user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
	"kind" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_login_at" timestamp with time zone,
	PRIMARY KEY ("org_id", "subject")
);--> statement-breakpoint
CREATE INDEX "sso_identities_user_idx" ON "sso_identities" ("user_id");--> statement-breakpoint
-- SCIM externalId of a provisioned person (the SCIM id is the user id).
ALTER TABLE "memberships" ADD COLUMN "external_id" text;--> statement-breakpoint
CREATE UNIQUE INDEX "groups_external_uq" ON "groups" ("org_id", "external_id") WHERE "external_id" IS NOT NULL;
