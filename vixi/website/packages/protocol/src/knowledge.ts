// Vixi AI for Work knowledge API (docs/enterprise/CONTRACT.md §1.2, §2 "Knowledge"): bodies and response shapes.
import { z } from "zod";

export const SPACE_KINDS = ["personal", "team", "company", "restricted", "shared", "class"] as const;
export type SpaceKind = (typeof SPACE_KINDS)[number];
export const CLASSIFICATION_LEVELS = ["public", "internal", "confidential", "restricted"] as const;
export type ClassificationLevel = (typeof CLASSIFICATION_LEVELS)[number];
export const classificationRank = (c: string): number => Math.max(0, CLASSIFICATION_LEVELS.indexOf(c as ClassificationLevel));
export const SPACE_ROLES = ["reader", "editor", "owner"] as const;
export type SpaceRole = (typeof SPACE_ROLES)[number];
export const SOURCE_PROVIDERS = [
  "drive", "sharepoint", "slack", "notion", "confluence", "jira", "linear", "github", "gmail", "upload", "web", "zendesk", "hubspot", "salesforce",
  // Meeting notes filed by the meeting teammate (E3.8): created by control only, never added by hand.
  "meeting",
] as const;
export type SourceProvider = (typeof SOURCE_PROVIDERS)[number];
/** Providers with a connector in this version (E1.2). */
export const SUPPORTED_SOURCE_PROVIDERS: readonly SourceProvider[] = ["upload", "drive", "slack", "notion", "github", "confluence", "jira", "linear", "web"];
/**
 * Where an answer will be shown. `slack_public` = a public Slack channel: only org-wide content (company-audience
 * Spaces, org-visible source ACL, at most internal). `slack_private` must list the channel's members in `audience`.
 * Microsoft Teams and Google Chat (E3.7) have the same three audiences: `*_dm` (the asker), `*_private` (every member
 * holds both keys) and `*_public` (org-wide content only).
 */
export const ANSWER_CHANNELS = [
  "web", "mobile", "agent", "slack_dm", "slack_private", "slack_public", "mcp", "api",
  "teams_dm", "teams_private", "teams_public", "gchat_dm", "gchat_private", "gchat_public",
] as const;
export type AnswerChannel = (typeof ANSWER_CHANNELS)[number];
/** Channels where only org-wide content may be used (a public Slack channel, a Teams channel or Chat space with people who can't all be checked). */
export const isOrgWideOnlyChannel = (c: string | null | undefined) => c === "slack_public" || c === "teams_public" || c === "gchat_public";
/** Channels shown to more than the asker (no restricted hints inline). */
export const isGroupChannel = (c: string | null | undefined) => !!c && /_(public|private)$/.test(c);

const Uuid = z.string().uuid();
const SpaceIds = z.array(Uuid).max(50).optional();

export const SpaceMemberInput = z.object({
  principalType: z.enum(["user", "group", "org"]),
  principalId: Uuid.nullable().optional(),
  role: z.enum(SPACE_ROLES).default("reader"),
});
export type SpaceMemberInput = z.infer<typeof SpaceMemberInput>;
export const CreateSpaceBody = z.object({
  name: z.string().trim().min(1).max(120),
  kind: z.enum(["team", "company", "restricted", "shared", "class"]),
  description: z.string().trim().max(2000).optional(),
  classification: z.enum(CLASSIFICATION_LEVELS).optional(),
  discoverable: z.boolean().optional(),
  members: z.array(SpaceMemberInput).max(500).optional(),
});
export const PatchSpaceBody = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().trim().max(2000).nullable().optional(),
  classification: z.enum(CLASSIFICATION_LEVELS).optional(),
  discoverable: z.boolean().optional(),
});
export const SpaceMembersBody = z.object({ members: z.array(SpaceMemberInput).min(1).max(1000) });
export const CreateSourceBody = z.object({
  provider: z.enum(SOURCE_PROVIDERS),
  /** `org:<org connection id>` (workspace install) or `user:<connection id>` (the caller's own connection, e.g. `user:google`). */
  connectionRef: z.string().max(200).nullable().optional(),
  config: z.record(z.string(), z.unknown()).default({}),
});
export const UploadFileBody = z.object({
  name: z.string().trim().min(1).max(255),
  mime: z.string().max(200).optional(),
  contentBase64: z.string().min(1),
  classification: z.enum(CLASSIFICATION_LEVELS).optional(),
});
export const SearchBody = z.object({ query: z.string().trim().min(1).max(1000), spaceIds: SpaceIds, limit: z.number().int().min(1).max(25).optional() });
export const AnswerBody = z.object({
  question: z.string().trim().min(1).max(2000),
  spaceIds: SpaceIds,
  channel: z.enum(ANSWER_CHANNELS).optional(),
  /** Everyone who will see the answer (slack_private); each must hold both keys for every source used. */
  audience: z.array(Uuid).max(500).optional(),
});
export const AccessRequestBody = z.object({ documentId: z.string().min(1).max(80), reason: z.string().trim().min(1).max(500) });
export const DecideAccessBody = z.object({ approve: z.boolean() });
export const SaveAnswerBody = z.object({
  question: z.string().trim().min(1).max(2000),
  answer_md: z.string().trim().min(1).max(20000),
  spaceId: Uuid,
  citations: z.array(z.object({ n: z.number().int().min(1), documentId: Uuid, chunkId: z.number().int().optional() })).max(50).default([]),
});
export const VerifyAnswerBody = z.object({ reviewAt: z.string().datetime().optional(), answer_md: z.string().trim().min(1).max(20000).optional() });
export const MemoryScope = z.enum(["agent", "team", "org"]);
export const RememberBody = z.object({
  text: z.string().trim().min(1).max(2000),
  scope: MemoryScope.default("agent"),
  teamId: Uuid.optional(),
  sourceDocumentIds: z.array(Uuid).max(20).optional(),
});

export interface Space {
  id: string; name: string; kind: SpaceKind; description: string | null; classification: ClassificationLevel;
  discoverable: boolean; ownerId: string | null; role: SpaceRole | null; createdAt: string;
}
/** GET /spaces/:id */
export interface SpaceDetail extends Space { members: SpaceMember[]; sources: Source[] }
export interface SpaceMember { principalType: "user" | "group" | "org"; principalId: string | null; role: SpaceRole }
export interface Source {
  id: string; spaceId: string; provider: SourceProvider; connectionRef: string | null; config: Record<string, unknown>;
  status: string; lastSyncedAt: string | null; error: string | null; documents?: number; createdAt: string;
}
/** GET /sources/:id/webhook/notion: the URL to paste into Notion, and the verification tokens Notion's handshake sent. */
export interface NotionWebhookState { url: string; verified: boolean; verifiedAt: string | null; pending: Array<{ token: string; at: string }> }
export interface SearchResult {
  chunkId: number; documentId: string; title: string; url: string | null; snippet: string;
  /** Space name (spaceId has the id). */
  space: string; spaceId: string; owner: string | null; updatedAt: string | null; classification: ClassificationLevel; score: number;
}
export interface Citation {
  n: number; chunkId: number; documentId: string; title: string; url: string | null; owner: string | null; updatedAt: string | null;
  space: string; classification: ClassificationLevel;
}
/** A relevant document the asker can't open: who owns it and its id, never its title or content. */
export interface RestrictedHint { documentTitleRedacted: true; ownerName: string | null; ownerId: string | null; documentId: string }
export interface AnswerResult {
  answer_md: string; citations: Citation[]; confidence: number; verifiedAnswerId?: string;
  restrictedHints: RestrictedHint[]; gapId?: string;
  /** Set when two of the documents used are an open conflict pair (GET /knowledge/conflicts): its summary. */
  conflictNote: string | null;
}
export interface VerifiedAnswer {
  id: string; spaceId: string | null; question: string; answer_md: string; citations: Array<{ n: number; documentId: string; chunkId?: number; title?: string; url?: string | null }>;
  status: "draft" | "verified" | "archived"; verifiedBy: string | null; verifiedAt: string | null; reviewAt: string | null; createdAt: string;
}
export interface KnowledgeGap {
  id: string; spaceId: string | null; question: string; count: number; lastAskedAt: string; status: "open" | "drafted" | "closed"; assignee: string | null;
}
export interface KnowledgeConflict { id: string; docA: string; docB: string; titleA: string; titleB: string; summary: string; status: string; createdAt: string }
export interface AccessRequest {
  id: string; documentId: string; requesterId: string; ownerId: string | null; reason: string; status: "pending" | "approved" | "denied";
  decidedAt: string | null; createdAt: string; sharedInSource?: boolean; needsSpaceAccess?: boolean;
  /** Only on `toDecide` (the owner can open the document). */
  documentTitle?: string; requesterName?: string;
  /** On `toDecide` and the decide answer: the document's Space, so the owner can add the requester to it (needsSpaceAccess). */
  spaceId?: string; spaceName?: string;
}
/** GET /knowledge/access-requests */
export interface AccessRequestList { mine: AccessRequest[]; toDecide: AccessRequest[] }
/** POST /spaces/:id/files */
export interface UploadResult { document: { id: string; title: string; mime: string | null; classification: ClassificationLevel; indexed: boolean }; sourceId: string }
export interface Memory { id: string; scope: "agent" | "team" | "org"; scopeId: string | null; text: string; createdAt: string; score?: number }
