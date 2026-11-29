-- Vixi AI for Work E1 knowledge (docs/enterprise/CONTRACT.md §1.2). Hand-written: pgvector, hnsw, generated tsvector, gin.
-- spaces / space_members already exist (0010). Requires the pgvector image (pgvector/pgvector:pg16) and a role allowed
-- to create the extension.
CREATE EXTENSION IF NOT EXISTS vector;--> statement-breakpoint
CREATE TABLE "sources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL REFERENCES "orgs"("id") ON DELETE CASCADE,
	"space_id" uuid NOT NULL REFERENCES "spaces"("id") ON DELETE CASCADE,
	"provider" text NOT NULL,
	"connection_ref" text,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"sync_cursor" jsonb,
	"status" text DEFAULT 'idle' NOT NULL,
	"last_synced_at" timestamp with time zone,
	"error" text,
	"created_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX "sources_space_idx" ON "sources" USING btree ("org_id","space_id");--> statement-breakpoint
CREATE TABLE "documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL REFERENCES "orgs"("id") ON DELETE CASCADE,
	"source_id" uuid NOT NULL REFERENCES "sources"("id") ON DELETE CASCADE,
	"space_id" uuid NOT NULL REFERENCES "spaces"("id") ON DELETE CASCADE,
	"external_id" text NOT NULL,
	"title" text NOT NULL,
	"url" text,
	"mime" text,
	"owner_email" text,
	"owner_id" uuid REFERENCES "users"("id") ON DELETE SET NULL,
	"author_ids" uuid[] DEFAULT '{}' NOT NULL,
	"classification" text DEFAULT 'internal' NOT NULL,
	"updated_at_source" timestamp with time zone,
	"content_hash" text,
	"acl_users" uuid[] DEFAULT '{}' NOT NULL,
	"acl_groups" uuid[] DEFAULT '{}' NOT NULL,
	"acl_public_in_org" boolean DEFAULT false NOT NULL,
	"source_acl" jsonb,
	"blob_key" text,
	"checked_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX "documents_source_ext_uq" ON "documents" USING btree ("source_id","external_id");--> statement-breakpoint
CREATE INDEX "documents_space_idx" ON "documents" USING btree ("org_id","space_id");--> statement-breakpoint
CREATE TABLE "chunks" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"document_id" uuid NOT NULL REFERENCES "documents"("id") ON DELETE CASCADE,
	"org_id" uuid NOT NULL,
	"space_id" uuid NOT NULL,
	"ord" integer NOT NULL,
	"heading" text,
	"text" text NOT NULL,
	"tokens" integer NOT NULL,
	"embedding" vector(1024),
	"tsv" tsvector GENERATED ALWAYS AS (to_tsvector('simple', coalesce("heading", '') || ' ' || "text")) STORED,
	"acl_users" uuid[] DEFAULT '{}' NOT NULL,
	"acl_groups" uuid[] DEFAULT '{}' NOT NULL,
	"acl_public_in_org" boolean DEFAULT false NOT NULL
);--> statement-breakpoint
CREATE INDEX "chunks_embedding_hnsw" ON "chunks" USING hnsw ("embedding" vector_cosine_ops);--> statement-breakpoint
CREATE INDEX "chunks_tsv_gin" ON "chunks" USING gin ("tsv");--> statement-breakpoint
CREATE INDEX "chunks_acl_users_gin" ON "chunks" USING gin ("acl_users");--> statement-breakpoint
CREATE INDEX "chunks_acl_groups_gin" ON "chunks" USING gin ("acl_groups");--> statement-breakpoint
CREATE INDEX "chunks_org_space_idx" ON "chunks" USING btree ("org_id","space_id");--> statement-breakpoint
CREATE INDEX "chunks_document_idx" ON "chunks" USING btree ("document_id","ord");--> statement-breakpoint
CREATE TABLE "answers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL REFERENCES "orgs"("id") ON DELETE CASCADE,
	"space_id" uuid REFERENCES "spaces"("id") ON DELETE CASCADE,
	"question" text NOT NULL,
	"answer_md" text NOT NULL,
	"citations" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"embedding" vector(1024),
	"created_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
	"verified_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
	"verified_at" timestamp with time zone,
	"review_at" timestamp with time zone,
	"status" text DEFAULT 'draft' NOT NULL,
	"gap_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX "answers_org_idx" ON "answers" USING btree ("org_id","status");--> statement-breakpoint
CREATE INDEX "answers_citations_gin" ON "answers" USING gin ("citations" jsonb_path_ops);--> statement-breakpoint
CREATE TABLE "gaps" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL REFERENCES "orgs"("id") ON DELETE CASCADE,
	"space_id" uuid REFERENCES "spaces"("id") ON DELETE CASCADE,
	"question" text NOT NULL,
	"question_key" text NOT NULL,
	"asked_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
	"count" integer DEFAULT 1 NOT NULL,
	"last_asked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"assignee" uuid REFERENCES "users"("id") ON DELETE SET NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX "gaps_question_uq" ON "gaps" USING btree ("org_id","space_id","question_key") NULLS NOT DISTINCT;--> statement-breakpoint
CREATE TABLE "conflicts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL REFERENCES "orgs"("id") ON DELETE CASCADE,
	"doc_a" uuid NOT NULL REFERENCES "documents"("id") ON DELETE CASCADE,
	"doc_b" uuid NOT NULL REFERENCES "documents"("id") ON DELETE CASCADE,
	"chunk_a" bigint,
	"chunk_b" bigint,
	"summary" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX "conflicts_pair_uq" ON "conflicts" USING btree ("doc_a","doc_b","chunk_a","chunk_b");--> statement-breakpoint
CREATE INDEX "conflicts_org_idx" ON "conflicts" USING btree ("org_id","status");--> statement-breakpoint
CREATE TABLE "access_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL REFERENCES "orgs"("id") ON DELETE CASCADE,
	"requester_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
	"document_id" uuid NOT NULL REFERENCES "documents"("id") ON DELETE CASCADE,
	"owner_id" uuid REFERENCES "users"("id") ON DELETE SET NULL,
	"reason" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"decided_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX "access_requests_pending_uq" ON "access_requests" USING btree ("requester_id","document_id") WHERE "status" = 'pending';--> statement-breakpoint
CREATE INDEX "access_requests_owner_idx" ON "access_requests" USING btree ("org_id","owner_id","status");--> statement-breakpoint
CREATE TABLE "memories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL REFERENCES "orgs"("id") ON DELETE CASCADE,
	"scope" text NOT NULL,
	"scope_id" uuid,
	"text" text NOT NULL,
	"embedding" vector(1024),
	"tsv" tsvector GENERATED ALWAYS AS (to_tsvector('simple', "text")) STORED,
	"source_refs" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"acl_users" uuid[] DEFAULT '{}' NOT NULL,
	"acl_groups" uuid[] DEFAULT '{}' NOT NULL,
	"acl_public_in_org" boolean DEFAULT false NOT NULL,
	"created_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "memories_scope_chk" CHECK ("scope" IN ('team', 'org', 'agent'))
);--> statement-breakpoint
CREATE INDEX "memories_embedding_hnsw" ON "memories" USING hnsw ("embedding" vector_cosine_ops);--> statement-breakpoint
CREATE INDEX "memories_acl_users_gin" ON "memories" USING gin ("acl_users");--> statement-breakpoint
CREATE INDEX "memories_acl_groups_gin" ON "memories" USING gin ("acl_groups");--> statement-breakpoint
CREATE INDEX "memories_org_idx" ON "memories" USING btree ("org_id","scope","scope_id");
