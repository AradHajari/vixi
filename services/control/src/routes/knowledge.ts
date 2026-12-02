// Vixi AI for Work knowledge API (CONTRACT §2 "Knowledge" + "Internal"): spaces, sources, uploads, search, answers,
// access requests, verified answers, gaps, conflicts, memories; and the instance → control endpoints used by the
// `hermes_cloud_work` toolset (python/hermes_cloud/hermes_cloud/hermes_plugin/work.py, org.py).
import {
  AccessRequestBody, AnswerBody, CreateSourceBody, CreateSpaceBody, DecideAccessBody, hasPermission, PatchSpaceBody, RememberBody,
  SaveAnswerBody, SearchBody, type Source, type Space, SpaceMembersBody, type SpaceMember, SUPPORTED_SOURCE_PROVIDERS, UploadFileBody, VerifyAnswerBody,
  type SpaceMemberInput, type SpaceDetail, MemoryScope,
} from "@hermes/protocol";
import { withApprove } from "../lib/decision";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Ctx } from "../context";
import { connections, documents, groups, memberships, orgConnections, orgDomains, orgs, sources, spaceMembers, spaces, users } from "../db/schema";
import type { AuthHooks } from "../lib/auth";
import { userAuth, orgAuth, instanceAuth } from "../lib/auth";
import { conflict, forbidden, HttpError, invalid, notFound } from "../lib/errors";
import { orgKilled } from "../services/policy";
import { parse } from "../lib/validate";
import { browserDomainsFor } from "../services/trust";
import { readableSpaceIds, refreshSpaceAcls, trimAgentSpaces, unassignRemovedAgents } from "../services/agent-spaces";
import { agentContext } from "../services/agents";
import { writeAudit } from "../services/audit";
import { createAccessRequest, decideAccessRequest, listAccessRequests } from "../services/knowledge/access";
import { canManageSpace, isUuid, type Principal, requirePrincipal, resolvePrincipal, type SpaceAccess, spacesFor } from "../services/knowledge/acl";
import { answer } from "../services/knowledge/answer";
import { answerDto, draftGap, listAnswers, listConflicts, listGaps, saveAnswer, scanConflicts, verifyAnswer } from "../services/knowledge/curation";
import { kdeps } from "../services/knowledge/deps";
import { guessMime, MAX_EXTRACT_BYTES, SUPPORTED_UPLOAD_EXTENSIONS } from "../services/knowledge/extract";
import { deleteSource, markDeleted } from "../services/knowledge/ingest";
import { confirmNotionToken, notionWebhookState } from "../services/knowledge/webhooks";
import { deleteMemory, listMemories, recall, remember } from "../services/knowledge/memories";
import { search, visibleDocuments } from "../services/knowledge/search";

const UPLOAD_BODY_LIMIT = Math.ceil(MAX_EXTRACT_BYTES * 1.4) + 64 * 1024;
/** Source provider → the connection that holds its token. */
const PROVIDER_CONNECTION: Record<string, string> = {
  drive: "google", slack: "slack", notion: "notion", github: "github", confluence: "atlassian", jira: "atlassian", linear: "linear",
};

/** A document title from an upload name: the last path component, no control characters (so "../../etc/x.pdf" is "x.pdf"). */
export const cleanTitle = (name: string) => name.replace(/\\/g, "/").split("/").pop()!.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 200) || "Untitled";
const id = (s: string, what: string) => { if (!isUuid(s)) throw notFound(`${what} not found`); return s; };
const actorOf = (req: FastifyRequest) => `device:${userAuth(req).deviceId}`;

export const spaceDto = (s: SpaceAccess): Space => ({
  id: s.id, name: s.name, kind: s.kind as Space["kind"], description: s.description, classification: s.classification as Space["classification"],
  discoverable: s.discoverable, ownerId: s.ownerId, role: s.role, createdAt: s.createdAt.toISOString(),
});
const sourceDto = (s: typeof sources.$inferSelect, docs?: number): Source => ({
  id: s.id, spaceId: s.spaceId, provider: s.provider as Source["provider"], connectionRef: s.connectionRef, config: s.config, status: s.status,
  lastSyncedAt: s.lastSyncedAt?.toISOString() ?? null, error: s.error, createdAt: s.createdAt.toISOString(), ...(docs !== undefined ? { documents: docs } : {}),
});

function validateConfig(provider: string, config: Record<string, unknown>) {
  const ids = (k: string) => Array.isArray(config[k]) && (config[k] as unknown[]).length > 0 && (config[k] as unknown[]).every((x) => typeof x === "string" && /^[A-Za-z0-9_-]{1,200}$/.test(x));
  if (provider === "drive" && !ids("folderIds") && !ids("fileIds")) throw invalid("Pick at least one Drive folder or file (config.folderIds / config.fileIds)");
  if (provider === "slack" && !ids("channelIds")) throw invalid("Pick at least one Slack channel (config.channelIds)");
  if (provider === "notion" && !(typeof config.rootPageId === "string" && /^[0-9a-fA-F-]{32,36}$/.test(config.rootPageId))) throw invalid("Share a root page with the integration and set config.rootPageId");
  const list = (k: string, re: RegExp) => Array.isArray(config[k]) && (config[k] as unknown[]).length > 0 && (config[k] as unknown[]).length <= 200
    && (config[k] as unknown[]).every((x) => typeof x === "string" && re.test(x));
  const cloud = () => { if (config.cloudId !== undefined && !(typeof config.cloudId === "string" && /^[0-9a-f-]{36}$/i.test(config.cloudId))) throw invalid("config.cloudId must be an Atlassian site id"); };
  if (provider === "github" && !list("repos", /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/) && !(typeof config.org === "string" && /^[A-Za-z0-9-]{1,100}$/.test(config.org))) {
    throw invalid("Pick repositories (config.repos: [\"owner/name\"]) or a whole organization (config.org)");
  }
  if (provider === "confluence") { cloud(); if (!list("spaceKeys", /^[A-Za-z0-9_~-]{1,255}$/)) throw invalid("Pick at least one Confluence space (config.spaceKeys)"); }
  if (provider === "jira") { cloud(); if (!list("projectKeys", /^[A-Z][A-Z0-9_]{0,49}$/)) throw invalid("Pick at least one Jira project (config.projectKeys)"); }
  if (provider === "linear" && !list("teamIds", /^[A-Za-z0-9-]{1,64}$/)) throw invalid("Pick at least one Linear team (config.teamIds)");
  if (provider === "web") {
    const urls = [...(Array.isArray(config.urls) ? config.urls : []), ...(config.sitemapUrl !== undefined ? [config.sitemapUrl] : [])];
    if (!urls.length || urls.length > 200 || !urls.every((u) => typeof u === "string" && /^https:\/\/[^\s]{4,2000}$/.test(u))) throw invalid("Add https URLs (config.urls) or a sitemap (config.sitemapUrl)");
  }
}

/** Web sources only crawl the org's own public site: every URL must be on a verified domain (or a subdomain of one). */
export function webHostAllowed(url: string, verified: string[]) {
  let host: string;
  try { const u = new URL(url); if (u.protocol !== "https:" || u.username || u.password || u.port) return false; host = u.hostname.toLowerCase(); } catch { return false; }
  return verified.some((d) => host === d || host.endsWith(`.${d}`));
}

export function knowledgeRoutes(app: FastifyInstance, ctx: Ctx, hooks: AuthHooks) {
  const SEARCH_RL = { rateLimit: { max: ctx.env.KNOWLEDGE_RATE_LIMIT_MAX, timeWindow: "1 minute" } };
  const ANSWER_RL = { rateLimit: { max: Math.max(1, Math.floor(ctx.env.KNOWLEDGE_RATE_LIMIT_MAX / 2)), timeWindow: "1 minute" } };
  const ask = { preHandler: hooks.requirePermission("knowledge.ask") };
  const P = (req: FastifyRequest) => requirePrincipal(ctx.db, userAuth(req).user.id, orgAuth(req).org.id);
  const now = () => new Date(ctx.clock.now());

  async function loadSpace(p: Principal, spaceId: string) {
    const [s] = await ctx.db.select().from(spaces).where(and(eq(spaces.id, id(spaceId, "Space")), eq(spaces.orgId, p.orgId)));
    if (!s) throw notFound("Space not found");
    return s;
  }
  /** Space must be visible to P (member) — or P is an admin managing a non-personal Space. */
  async function managedSpace(p: Principal, spaceId: string, need: "owner" | "editor") {
    const s = await loadSpace(p, spaceId);
    if (!(await canManageSpace(ctx.db, p, s, need))) {
      if (!(await spacesFor(ctx.db, p)).some((x) => x.id === s.id)) throw notFound("Space not found");
      throw forbidden(need === "owner" ? "Only the Space's owners can do this" : "Only the Space's owners and editors can do this");
    }
    return s;
  }
  async function checkMembers(orgId: string, kind: string, members: SpaceMemberInput[]) {
    const userIds = members.filter((m) => m.principalType === "user").map((m) => m.principalId ?? "");
    const groupIds = members.filter((m) => m.principalType === "group").map((m) => m.principalId ?? "");
    if (userIds.some((u) => !isUuid(u)) || groupIds.some((g) => !isUuid(g))) throw invalid("Every user and group member needs a principalId");
    let agentIds = new Set<string>();
    if (userIds.length) {
      const ok = await ctx.db.select({ id: memberships.userId, role: memberships.role, kind: users.kind }).from(memberships)
        .innerJoin(users, eq(users.id, memberships.userId))
        .where(and(eq(memberships.orgId, orgId), inArray(memberships.userId, userIds), sql`${memberships.status} <> 'suspended'`));
      if (ok.length !== new Set(userIds).size) throw invalid("Every member must be in the organization");
      if (!["shared", "class"].includes(kind) && ok.some((m) => m.role === "guest")) throw invalid("Guests can only join shared Spaces");
      agentIds = new Set(ok.filter((m) => m.kind === "agent").map((m) => m.id));
      // AI teammates only ever read a Space (they're given it on the teammate's Spaces tab, never promoted here).
      if (members.some((m) => m.principalType === "user" && agentIds.has(m.principalId!) && m.role !== "reader")) throw invalid("An AI teammate can only read a Space");
    }
    if (groupIds.length) {
      const ok = await ctx.db.select({ id: groups.id }).from(groups).where(and(eq(groups.orgId, orgId), inArray(groups.id, groupIds)));
      if (ok.length !== new Set(groupIds).size) throw invalid("Unknown group");
    }
    return {
      members: members.map((m) => ({ principalType: m.principalType, principalId: m.principalType === "org" ? orgId : m.principalId!, role: m.role })),
      agentIds,
    };
  }
  const dbError = (e: unknown): never => {
    const code = (e as { code?: string }).code ?? (e as { cause?: { code?: string } }).cause?.code;
    if (code === "23514") throw invalid("Restricted Spaces are never discoverable");
    if (code === "23505") throw conflict("Duplicate member");
    throw e;
  };

  // ---- spaces
  app.get<{ Querystring: { for?: string } }>("/v1/spaces", ask, async (req) => {
    const p = await P(req);
    // `?for=<userId>`: ids of the Spaces that person can read (the teammate wizard disables the rest for a chosen owner).
    if (req.query.for !== undefined) {
      if (!hasPermission(p.role, "agents.manage") && req.query.for !== p.userId) throw forbidden("Only admins can look up another person's Spaces");
      if (!isUuid(req.query.for)) throw invalid("for: a user id");
      return { spaceIds: await readableSpaceIds(ctx.db, p.orgId, req.query.for) };
    }
    return { spaces: (await spacesFor(ctx.db, p)).map(spaceDto) };
  });

  app.post("/v1/spaces", { preHandler: hooks.requirePermission("spaces.create") }, async (req, reply) => {
    const b = parse(CreateSpaceBody, req.body);
    const p = await P(req);
    if (b.kind === "company" && !hasPermission(p.role, "org.manage")) throw forbidden("Only admins can create company-wide Spaces");
    if (b.kind === "class" && orgAuth(req).org.kind !== "school") throw invalid("Class Spaces are for school organizations");
    const discoverable = b.kind === "restricted" ? false : b.discoverable ?? true;
    if (b.kind === "restricted" && b.discoverable) throw invalid("Restricted Spaces are never discoverable");
    const classification = b.classification ?? (b.kind === "restricted" ? "restricted" : "internal");
    const { members, agentIds } = await checkMembers(p.orgId, b.kind, [
      ...(b.members ?? []).filter((m) => !(m.principalType === "user" && m.principalId === p.userId)),
      ...(b.kind === "company" ? [{ principalType: "org" as const, principalId: p.orgId, role: "reader" as const }] : []),
    ]);
    if (agentIds.size) throw invalid("Give an AI teammate a Space on the teammate's Spaces tab");
    const s = await ctx.db.transaction(async (tx) => {
      const [s] = await tx.insert(spaces).values({ orgId: p.orgId, kind: b.kind, name: b.name, description: b.description ?? null, ownerId: p.userId, classification, discoverable, createdAt: now() }).returning();
      const rows = [{ spaceId: s!.id, principalType: "user" as const, principalId: p.userId, role: "owner" as const }, ...members.map((m) => ({ spaceId: s!.id, ...m }))];
      await tx.insert(spaceMembers).values(rows).onConflictDoNothing();
      return s!;
    }).catch(dbError);
    await writeAudit(ctx.db, { userId: p.userId, orgId: p.orgId, actor: actorOf(req), action: "space.create", target: s.id, meta: { kind: s.kind, classification, discoverable } });
    return reply.status(201).send(spaceDto((await spacesFor(ctx.db, p)).find((x) => x.id === s.id)!));
  });

  app.patch<{ Params: { id: string } }>("/v1/spaces/:id", ask, async (req) => {
    const b = parse(PatchSpaceBody, req.body);
    const p = await P(req);
    const s = await managedSpace(p, req.params.id, "owner");
    if (s.kind === "personal" && (b.discoverable || b.classification)) throw invalid("Personal Spaces are always private");
    if (s.kind === "restricted" && b.discoverable) throw invalid("Restricted Spaces are never discoverable");
    await ctx.db.update(spaces).set({
      ...(b.name ? { name: b.name } : {}), ...(b.description !== undefined ? { description: b.description } : {}),
      ...(b.classification ? { classification: b.classification } : {}), ...(b.discoverable !== undefined ? { discoverable: b.discoverable } : {}),
    }).where(eq(spaces.id, s.id)).catch(dbError);
    await writeAudit(ctx.db, { userId: p.userId, orgId: p.orgId, actor: actorOf(req), action: "space.update", target: s.id, meta: { fields: Object.keys(b) } });
    const mine = (await spacesFor(ctx.db, p)).find((x) => x.id === s.id);
    const [fresh] = await ctx.db.select().from(spaces).where(eq(spaces.id, s.id));
    return mine ? spaceDto(mine) : { id: fresh!.id, name: fresh!.name, kind: fresh!.kind, description: fresh!.description, classification: fresh!.classification, discoverable: fresh!.discoverable, ownerId: fresh!.ownerId, role: null, createdAt: fresh!.createdAt.toISOString() };
  });

  /** One Space with its members and sources (document counts): what the Space page shows. Same visibility as /members. */
  app.get<{ Params: { id: string } }>("/v1/spaces/:id", ask, async (req): Promise<SpaceDetail> => {
    const p = await P(req);
    const s = await loadSpace(p, req.params.id);
    const mine = (await spacesFor(ctx.db, p)).find((x) => x.id === s.id);
    if (!mine && !(await canManageSpace(ctx.db, p, s))) throw notFound("Space not found");
    const members = await ctx.db.select().from(spaceMembers).where(eq(spaceMembers.spaceId, s.id));
    const rows = await ctx.db.select().from(sources).where(and(eq(sources.spaceId, s.id), eq(sources.exposureOnly, false))).orderBy(sources.createdAt);
    const counts = await ctx.db.select({ sourceId: documents.sourceId, n: sql<number>`count(*)::int` }).from(documents)
      .where(and(eq(documents.spaceId, s.id), isNull(documents.deletedAt))).groupBy(documents.sourceId);
    const base: Space = mine ? spaceDto(mine) : {
      id: s.id, name: s.name, kind: s.kind as Space["kind"], description: s.description, classification: s.classification as Space["classification"],
      discoverable: s.discoverable, ownerId: s.ownerId, role: null, createdAt: s.createdAt.toISOString(),
    };
    return {
      ...base,
      members: members.map((m): SpaceMember => ({ principalType: m.principalType, principalId: m.principalId, role: m.role })),
      sources: rows.map((r) => sourceDto(r, counts.find((c) => c.sourceId === r.id)?.n ?? 0)),
    };
  });

  app.get<{ Params: { id: string } }>("/v1/spaces/:id/members", ask, async (req) => {
    const p = await P(req);
    const s = await loadSpace(p, req.params.id);
    const visible = (await spacesFor(ctx.db, p)).some((x) => x.id === s.id) || (await canManageSpace(ctx.db, p, s));
    if (!visible) throw notFound("Space not found");
    const rows = await ctx.db.select().from(spaceMembers).where(eq(spaceMembers.spaceId, s.id));
    return { members: rows.map((m): SpaceMember => ({ principalType: m.principalType, principalId: m.principalId, role: m.role })) };
  });

  app.put<{ Params: { id: string } }>("/v1/spaces/:id/members", ask, async (req) => {
    const b = parse(SpaceMembersBody, req.body);
    const p = await P(req);
    const s = await managedSpace(p, req.params.id, "owner");
    if (s.kind === "personal") throw invalid("Personal Spaces can't be shared");
    const { members, agentIds } = await checkMembers(p.orgId, s.kind, b.members);
    if (!members.some((m) => m.principalType === "user" && m.role === "owner" && !agentIds.has(m.principalId))) throw invalid("A Space needs at least one person as owner");
    if (s.kind === "company" && !members.some((m) => m.principalType === "org")) throw invalid("Company Spaces always include the whole organization");
    const changed = await ctx.db.transaction(async (tx) => {
      const before = await tx.delete(spaceMembers).where(eq(spaceMembers.spaceId, s.id)).returning();
      // Teammates join a Space only by being given it (agent-spaces.ts), so a member edit can keep or drop them, not add.
      const had = new Set(before.filter((m) => m.principalType === "user").map((m) => m.principalId));
      if (members.some((m) => m.principalType === "user" && agentIds.has(m.principalId) && !had.has(m.principalId))) throw invalid("Give an AI teammate a Space on the teammate's Spaces tab");
      await tx.insert(spaceMembers).values(members.map((m) => ({ spaceId: s.id, ...m })));
      // A teammate removed here loses the assignment too (agents.space_ids), so the two never drift.
      const gone = before.filter((m) => m.principalType === "user" && m.principalId && !members.some((n) => n.principalType === "user" && n.principalId === m.principalId));
      await unassignRemovedAgents(tx, s.id, gone.map((m) => m.principalId!));
      // A teammate whose owner just lost this Space loses it too (never wider than its owner).
      return trimAgentSpaces(tx, p.orgId, { spaceId: s.id });
    }).catch(dbError);
    await kdeps(ctx).queue.add({ name: "space-acl", spaceId: s.id });
    await refreshSpaceAcls(ctx, changed.filter((id) => id !== s.id));
    await writeAudit(ctx.db, { userId: p.userId, orgId: p.orgId, actor: actorOf(req), action: "space.members", target: s.id, meta: { count: members.length, members: members.map((m) => `${m.principalType}:${m.principalId}:${m.role}`) } });
    const rows = await ctx.db.select().from(spaceMembers).where(eq(spaceMembers.spaceId, s.id));
    return { members: rows.map((m): SpaceMember => ({ principalType: m.principalType, principalId: m.principalId, role: m.role })) };
  });

  // ---- sources
  app.get<{ Params: { id: string } }>("/v1/spaces/:id/sources", ask, async (req) => {
    const p = await P(req);
    const s = await loadSpace(p, req.params.id);
    if (!(await spacesFor(ctx.db, p)).some((x) => x.id === s.id) && !(await canManageSpace(ctx.db, p, s))) throw notFound("Space not found");
    const rows = await ctx.db.select().from(sources).where(and(eq(sources.spaceId, s.id), eq(sources.exposureOnly, false))).orderBy(sources.createdAt);
    const counts = await ctx.db.select({ sourceId: documents.sourceId, n: sql<number>`count(*)::int` }).from(documents)
      .where(and(eq(documents.spaceId, s.id), isNull(documents.deletedAt))).groupBy(documents.sourceId);
    return { sources: rows.map((r) => sourceDto(r, counts.find((c) => c.sourceId === r.id)?.n ?? 0)) };
  });

  app.post<{ Params: { id: string } }>("/v1/spaces/:id/sources", ask, async (req, reply) => {
    const b = parse(CreateSourceBody, req.body);
    const p = await P(req);
    const s = await managedSpace(p, req.params.id, "editor");
    if (!SUPPORTED_SOURCE_PROVIDERS.includes(b.provider)) throw invalid(`${b.provider} sources aren't available yet`);
    let ref: string | null = null;
    if (b.provider === "upload") {
      const [have] = await ctx.db.select().from(sources).where(and(eq(sources.spaceId, s.id), eq(sources.provider, "upload")));
      if (have) return reply.status(200).send(sourceDto(have));
    } else if (b.provider === "web") {
      // Public pages of the org's own site: no connection, org-visible content.
      validateConfig(b.provider, b.config);
      const verified = (await ctx.db.select({ d: orgDomains.domain }).from(orgDomains).where(and(eq(orgDomains.orgId, p.orgId), isNotNull(orgDomains.verifiedAt)))).map((d) => d.d.toLowerCase());
      const urls = [...((b.config.urls as string[] | undefined) ?? []), ...(typeof b.config.sitemapUrl === "string" ? [b.config.sitemapUrl] : [])];
      if (!urls.every((u) => webHostAllowed(u, verified))) throw invalid("Web sources can only crawl your verified domains (https)");
    } else {
      validateConfig(b.provider, b.config);
      ref = b.connectionRef ?? "";
      const want = PROVIDER_CONNECTION[b.provider]!;
      if (ref.startsWith("org:")) {
        if (s.kind === "personal") throw invalid("Personal Spaces use your own connections");
        if (!hasPermission(p.role, "org.manage")) throw forbidden("Only admins can attach workspace connections");
        const [c] = await ctx.db.select().from(orgConnections).where(and(eq(orgConnections.id, id(ref.slice(4), "Connection")), eq(orgConnections.orgId, p.orgId), eq(orgConnections.status, "active")));
        if (!c || c.provider !== want) throw invalid(`Connect the ${want} workspace app first`);
      } else if (ref.startsWith("user:")) {
        const [c] = await ctx.db.select().from(connections).where(and(eq(connections.userId, p.userId), eq(connections.connectionId, ref.slice(5)), isNotNull(connections.vaultItemId)));
        if (!c || ref.slice(5) !== want || c.state !== "connected") throw invalid(`Connect your ${want} account first`);
      } else throw invalid("connectionRef must be org:<connection id> or user:<connection>");
    }
    const [src] = await ctx.db.insert(sources).values({ orgId: p.orgId, spaceId: s.id, provider: b.provider, connectionRef: ref, config: b.config, createdBy: p.userId, createdAt: now() }).returning();
    await writeAudit(ctx.db, { userId: p.userId, orgId: p.orgId, actor: actorOf(req), action: "knowledge.source.create", target: src!.id, meta: { provider: b.provider, spaceId: s.id, connectionRef: ref } });
    if (b.provider !== "upload") {
      await kdeps(ctx).queue.add({ name: "sync", sourceId: src!.id });
      if (ctx.env.KNOWLEDGE_WEBHOOKS) await kdeps(ctx).queue.add({ name: "watch", sourceId: src!.id });
    }
    const [fresh] = await ctx.db.select().from(sources).where(eq(sources.id, src!.id));
    return reply.status(201).send(sourceDto(fresh!));
  });

  async function managedSource(p: Principal, sourceId: string) {
    const [src] = await ctx.db.select().from(sources).where(and(eq(sources.id, id(sourceId, "Source")), eq(sources.orgId, p.orgId)));
    if (!src) throw notFound("Source not found");
    await managedSpace(p, src.spaceId, "editor");
    return src;
  }
  app.post<{ Params: { id: string } }>("/v1/sources/:id/sync", ask, async (req, reply) => {
    const p = await P(req);
    const src = await managedSource(p, req.params.id);
    await kdeps(ctx).queue.add(src.provider === "upload" ? { name: "space-acl", spaceId: src.spaceId } : { name: "sync", sourceId: src.id });
    const [fresh] = await ctx.db.select().from(sources).where(eq(sources.id, src.id));
    return reply.status(202).send(sourceDto(fresh!));
  });
  // Notion webhook setup: Notion's handshake delivers a verification token here as a candidate; the admin pastes it into
  // Notion and confirms the one Notion accepted. Only that token then signs events (services/knowledge/webhooks.ts).
  app.get<{ Params: { id: string } }>("/v1/sources/:id/webhook/notion", ask, async (req, reply) => {
    const src = await managedSource(await P(req), req.params.id);
    if (src.provider !== "notion") throw notFound("Not a Notion source");
    reply.header("cache-control", "no-store");
    return notionWebhookState(ctx, src);
  });
  app.post<{ Params: { id: string } }>("/v1/sources/:id/webhook/notion", ask, async (req) => {
    const p = await P(req);
    const src = await managedSource(p, req.params.id);
    if (src.provider !== "notion") throw notFound("Not a Notion source");
    const b = parse(z.object({ verificationToken: z.string().min(1).max(300) }), req.body);
    if (!(await confirmNotionToken(ctx, src, b.verificationToken))) throw invalid("That token didn't come from Notion's verification request for this source.");
    await writeAudit(ctx.db, { userId: p.userId, orgId: p.orgId, actor: actorOf(req), action: "knowledge.source.webhook_verify", target: src.id, meta: { provider: "notion" } });
    return { verified: true };
  });
  app.delete<{ Params: { id: string } }>("/v1/sources/:id", ask, async (req, reply) => {
    const p = await P(req);
    const src = await managedSource(p, req.params.id);
    await deleteSource(ctx, src.id);
    await writeAudit(ctx.db, { userId: p.userId, orgId: p.orgId, actor: actorOf(req), action: "knowledge.source.delete", target: src.id, meta: { provider: src.provider } });
    return reply.status(204).send();
  });

  // ---- uploads (raw file in the blob store; extracted text is indexed)
  app.post<{ Params: { id: string } }>("/v1/spaces/:id/files", { ...ask, bodyLimit: UPLOAD_BODY_LIMIT, config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (req, reply) => {
    const b = parse(UploadFileBody, req.body);
    const p = await P(req);
    const s = await managedSpace(p, req.params.id, "editor");
    const ext = b.name.toLowerCase().split(".").pop() ?? "";
    if (!SUPPORTED_UPLOAD_EXTENSIONS.includes(ext)) throw invalid(`Upload PDF, DOCX, XLSX, Markdown, text, HTML or CSV files (not .${ext})`);
    // Buffer.from(…, "base64") silently skips invalid characters, so garbage "decodes" to garbage that then gets indexed.
    if (!/^[A-Za-z0-9+/\r\n]*={0,2}$/.test(b.contentBase64)) throw invalid("contentBase64 is not valid base64");
    const bytes = new Uint8Array(Buffer.from(b.contentBase64, "base64"));
    if (!bytes.length) throw invalid("The file is empty");
    if (bytes.length > MAX_EXTRACT_BYTES) throw new HttpError(400, "invalid", "Files can be up to 20 MB");
    const mime = guessMime(b.name, b.mime);
    let [src] = await ctx.db.select().from(sources).where(and(eq(sources.spaceId, s.id), eq(sources.provider, "upload")));
    if (!src) [src] = await ctx.db.insert(sources).values({ orgId: p.orgId, spaceId: s.id, provider: "upload", createdBy: p.userId, createdAt: now() }).returning();
    const externalId = randomUUID();
    const blobKey = `knowledge/${p.orgId}/${s.id}/${externalId}`;
    await kdeps(ctx).blobs.putBlob(blobKey, bytes, mime);
    const [doc] = await ctx.db.insert(documents).values({
      orgId: p.orgId, sourceId: src!.id, spaceId: s.id, externalId, title: cleanTitle(b.name), mime, ownerEmail: p.email, ownerId: p.userId,
      classification: b.classification ?? s.classification, blobKey, updatedAtSource: now(), createdAt: now(),
    }).returning();
    await writeAudit(ctx.db, { userId: p.userId, orgId: p.orgId, actor: actorOf(req), action: "knowledge.upload", target: doc!.id, meta: { spaceId: s.id, mime, bytes: bytes.length } });
    await kdeps(ctx).queue.add({ name: "ingest", documentId: doc!.id });
    const [fresh] = await ctx.db.select({ id: documents.id, title: documents.title, mime: documents.mime, classification: documents.classification, contentHash: documents.contentHash })
      .from(documents).where(eq(documents.id, doc!.id));
    return reply.status(201).send({ document: { id: fresh!.id, title: fresh!.title, mime: fresh!.mime, classification: fresh!.classification, indexed: !!fresh!.contentHash }, sourceId: src!.id });
  });

  app.get<{ Params: { id: string } }>("/v1/knowledge/documents/:id/file", ask, async (req, reply) => {
    const p = await P(req);
    const docId = id(req.params.id, "Document");
    const ok = await visibleDocuments(ctx, [p], await spacesFor(ctx.db, p), [docId]);
    const [d] = ok.has(docId) ? await ctx.db.select().from(documents).where(eq(documents.id, docId)) : [];
    if (!d?.blobKey) throw notFound("Document not found");
    const blob = await kdeps(ctx).blobs.getBlob(d.blobKey);
    if (!blob) throw notFound("The file is no longer stored");
    await writeAudit(ctx.db, { userId: p.userId, orgId: p.orgId, actor: actorOf(req), action: "knowledge.document.download", target: d.id });
    reply.header("content-type", blob.mime).header("cache-control", "private, no-store")
      .header("content-disposition", `attachment; filename="${d.title.replace(/[^\w.\- ]+/g, "_")}"`);
    return reply.send(Buffer.from(blob.bytes));
  });

  app.delete<{ Params: { id: string } }>("/v1/knowledge/documents/:id", ask, async (req, reply) => {
    const p = await P(req);
    const [d] = await ctx.db.select({ d: documents, provider: sources.provider }).from(documents).innerJoin(sources, eq(sources.id, documents.sourceId))
      .where(and(eq(documents.id, id(req.params.id, "Document")), eq(documents.orgId, p.orgId), isNull(documents.deletedAt)));
    if (!d) throw notFound("Document not found");
    await managedSpace(p, d.d.spaceId, "editor");
    if (d.provider !== "upload" && d.provider !== "meeting") throw invalid("Remove synced documents in their source (or detach the source)");
    await markDeleted(ctx, { documentId: d.d.id }, now());
    await writeAudit(ctx.db, { userId: p.userId, orgId: p.orgId, actor: actorOf(req), action: "knowledge.document.delete", target: d.d.id });
    return reply.status(204).send();
  });

  // ---- search + answers
  app.post("/v1/knowledge/search", { ...ask, config: SEARCH_RL }, async (req) => {
    const b = parse(SearchBody, req.body);
    return search(ctx, { principals: [await P(req)], query: b.query, spaceIds: b.spaceIds, limit: b.limit, channel: "web", actor: actorOf(req) });
  });

  async function audiencePrincipals(orgId: string, ids: string[] | undefined) {
    const out: Principal[] = [];
    for (const u of [...new Set(ids ?? [])]) {
      const ap = await resolvePrincipal(ctx.db, u, orgId);
      if (!ap) throw invalid("Everyone in the audience must be an active member");
      out.push(ap);
    }
    return out;
  }
  app.post("/v1/knowledge/answer", { ...ask, config: ANSWER_RL }, async (req) => {
    const b = parse(AnswerBody, req.body);
    const p = await P(req);
    if (orgKilled(orgAuth(req).org.settings)) throw conflict("Vixi AI is paused for this organization right now");
    if (/_private$/.test(b.channel ?? "") && !b.audience?.length) throw invalid("Private channel answers need the channel's members in audience");
    const extra = /_private$/.test(b.channel ?? "") ? (await audiencePrincipals(p.orgId, b.audience)).filter((x) => x.userId !== p.userId) : [];
    return answer(ctx, { principals: [p, ...extra], question: b.question, spaceIds: b.spaceIds, channel: b.channel ?? "web", actor: actorOf(req), orgName: orgAuth(req).org.name });
  });

  // ---- access requests
  app.post("/v1/knowledge/access-requests", { ...ask, config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req, reply) => {
    const b = parse(AccessRequestBody, req.body);
    return reply.status(201).send(await createAccessRequest(ctx, await P(req), b.documentId, b.reason, actorOf(req)));
  });
  app.get("/v1/knowledge/access-requests", ask, async (req) => listAccessRequests(ctx, await P(req)));
  app.post<{ Params: { id: string } }>("/v1/knowledge/access-requests/:id/decide", ask, async (req) =>
    decideAccessRequest(ctx, await P(req), req.params.id, parse(DecideAccessBody, withApprove(req.body)).approve, actorOf(req)));

  // ---- verified answers, gaps, conflicts
  app.get<{ Querystring: { status?: string } }>("/v1/knowledge/answers", ask, async (req) => {
    const status = req.query.status && ["draft", "verified", "archived"].includes(req.query.status) ? req.query.status : undefined;
    return { answers: (await listAnswers(ctx, await P(req), status)).map(answerDto) };
  });
  app.post("/v1/knowledge/answers", ask, async (req, reply) => reply.status(201).send(answerDto(await saveAnswer(ctx, await P(req), parse(SaveAnswerBody, req.body)))));
  app.post<{ Params: { id: string } }>("/v1/knowledge/answers/:id/verify", ask, async (req) =>
    answerDto(await verifyAnswer(ctx, await P(req), id(req.params.id, "Answer"), parse(VerifyAnswerBody, req.body))));
  app.get("/v1/knowledge/gaps", ask, async (req) => ({ gaps: await listGaps(ctx, await P(req)) }));
  app.post<{ Params: { id: string } }>("/v1/knowledge/gaps/:id/draft", ask, async (req, reply) =>
    reply.status(201).send(answerDto(await draftGap(ctx, await P(req), id(req.params.id, "Gap"), actorOf(req)))));
  app.get("/v1/knowledge/conflicts", ask, async (req) => ({ conflicts: await listConflicts(ctx, await P(req)) }));
  app.post("/v1/knowledge/conflicts/scan", { preHandler: hooks.requirePermission("org.manage") }, async (req) => ({ found: await scanConflicts(ctx, orgAuth(req).org.id) }));

  // ---- memories
  app.get<{ Querystring: { scope?: string } }>("/v1/knowledge/memories", ask, async (req) => {
    const scope = req.query.scope === undefined ? undefined : parse(MemoryScope, req.query.scope);
    return { memories: (await listMemories(ctx, await P(req))).filter((m) => !scope || m.scope === scope) };
  });
  app.post("/v1/knowledge/memories", { preHandler: hooks.requirePermission("chat.personal") }, async (req, reply) => {
    const b = parse(RememberBody, req.body);
    const p = await P(req);
    const m = await remember(ctx, { actor: p, requester: p, ...b, actorLabel: actorOf(req) });
    return reply.status(201).send({ id: m.id, scope: m.scope, scopeId: m.scopeId, text: m.text, createdAt: m.createdAt.toISOString() });
  });
  const del = async (req: FastifyRequest, memId: string) => { await deleteMemory(ctx, await P(req), id(memId, "Memory"), actorOf(req)); };
  app.delete<{ Params: { id: string } }>("/v1/knowledge/memories/:id", ask, async (req, reply) => { await del(req, req.params.id); return reply.status(204).send(); });
  app.delete("/v1/knowledge/memories", ask, async (req, reply) => { await del(req, parse(z.object({ id: z.string() }), req.body).id); return reply.status(204).send(); });

  // ================= internal (instance → control) =================
  const inst = { preHandler: hooks.requireInstance };
  const instActor = (req: FastifyRequest) => `instance:${instanceAuth(req).id}`;
  /** The instance user's principal, and the person it acts for (agents only; must be in the same org). */
  async function instPrincipals(req: FastifyRequest, onBehalfOf?: unknown) {
    const actor = await resolvePrincipal(ctx.db, instanceAuth(req).userId);
    if (!actor) throw forbidden("You're not in an organization");
    if (!hasPermission(actor.role, "knowledge.ask")) throw forbidden("Your role can't use company knowledge");
    if (onBehalfOf === undefined || onBehalfOf === null || onBehalfOf === actor.userId) return { actor, requester: actor };
    if (actor.kind !== "agent") throw forbidden("Only AI teammates act on behalf of someone");
    if (!isUuid(onBehalfOf)) throw invalid("onBehalfOf must be a user id");
    const requester = await resolvePrincipal(ctx.db, onBehalfOf, actor.orgId);
    if (!requester) throw forbidden("That person isn't an active member of your organization");
    return { actor, requester };
  }
  const OnBehalf = z.object({ onBehalfOf: z.string().nullable().optional() });

  app.get("/internal/org/context", inst, async (req, reply) => {
    reply.header("cache-control", "no-store");
    const [u] = await ctx.db.select().from(users).where(eq(users.id, instanceAuth(req).userId));
    const user = { id: u!.id, name: u!.name, kind: u!.kind };
    const p = await resolvePrincipal(ctx.db, u!.id);
    if (!p) return { org: null, membership: null, user, spaces: [], agent: null };
    const [o] = await ctx.db.select().from(orgs).where(eq(orgs.id, p.orgId));
    const domains = await ctx.db.select({ d: orgDomains.domain }).from(orgDomains).where(and(eq(orgDomains.orgId, p.orgId), isNotNull(orgDomains.verifiedAt)));
    const settings = (o!.settings ?? {}) as { allowedDomains?: unknown; browser?: { allowedDomains?: unknown } };
    const allowed = Array.isArray(settings.allowedDomains) ? settings.allowedDomains : Array.isArray(settings.browser?.allowedDomains) ? settings.browser!.allowedDomains as unknown[] : [];
    // Job, owner, stage, browser domains (services/agents.ts, E2.1); null for people.
    const agent = u!.kind === "agent" ? await agentContext(ctx, u!.id) : null;
    return {
      org: { id: o!.id, name: o!.name, slug: o!.slug, domains: domains.map((d) => d.d), allowedDomains: allowed.filter((d): d is string => typeof d === "string") },
      membership: { role: p.role }, user,
      spaces: (await spacesFor(ctx.db, p)).map((s) => ({ id: s.id, name: s.name, kind: s.kind })),
      agent,
      browserDomains: await browserDomainsFor(ctx, u!.id, o!.settings),
    };
  });

  app.post("/internal/knowledge/search", { ...inst, config: SEARCH_RL }, async (req) => {
    const b = parse(SearchBody.merge(OnBehalf), req.body);
    const { actor, requester } = await instPrincipals(req, b.onBehalfOf);
    const principals = requester === actor ? [actor] : [actor, requester];
    return search(ctx, { principals, query: b.query, spaceIds: b.spaceIds, limit: b.limit, channel: "agent", actor: instActor(req), onBehalfOf: requester === actor ? null : requester.userId });
  });

  app.post("/internal/knowledge/answer", { ...inst, config: ANSWER_RL }, async (req) => {
    const b = parse(AnswerBody.merge(OnBehalf), req.body);
    const { actor, requester } = await instPrincipals(req, b.onBehalfOf);
    const principals = requester === actor ? [actor] : [actor, requester];
    if (/_private$/.test(b.channel ?? "") && !b.audience?.length) throw invalid("Private channel answers need the channel's members in audience");
    const extra = /_private$/.test(b.channel ?? "") ? (await audiencePrincipals(actor.orgId, b.audience)).filter((x) => !principals.some((p) => p.userId === x.userId)) : [];
    const [o] = await ctx.db.select({ name: orgs.name, settings: orgs.settings }).from(orgs).where(eq(orgs.id, actor.orgId));
    if (orgKilled(o!.settings)) throw conflict("Vixi AI is paused for this organization right now");
    return answer(ctx, { principals: [...principals, ...extra], question: b.question, spaceIds: b.spaceIds, channel: b.channel ?? "agent", actor: instActor(req),
      onBehalfOf: requester === actor ? null : requester.userId, orgName: o!.name });
  });

  app.post("/internal/knowledge/remember", inst, async (req, reply) => {
    const b = parse(RememberBody.merge(OnBehalf).extend({ runRef: z.unknown().optional() }), req.body);
    const { actor, requester } = await instPrincipals(req, b.onBehalfOf);
    if (!hasPermission(actor.role, "chat.personal")) throw forbidden("Your role can't save memories");
    const m = await remember(ctx, { actor, requester, text: b.text, scope: b.scope, teamId: b.teamId, sourceDocumentIds: b.sourceDocumentIds, runRef: b.runRef, actorLabel: instActor(req) });
    return reply.status(201).send({ id: m.id });
  });

  app.post("/internal/knowledge/recall", inst, async (req) => {
    const b = parse(z.object({ query: z.string().trim().min(1).max(1000), limit: z.number().int().min(1).max(20).optional() }).merge(OnBehalf), req.body);
    const { actor, requester } = await instPrincipals(req, b.onBehalfOf);
    return { memories: await recall(ctx, { actor, requester, query: b.query, limit: b.limit, actorLabel: instActor(req) }) };
  });

  app.post("/internal/knowledge/access-requests", { ...inst, config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req, reply) => {
    const b = parse(AccessRequestBody.merge(OnBehalf), req.body);
    const { actor, requester } = await instPrincipals(req, b.onBehalfOf);
    const r = await createAccessRequest(ctx, requester, b.documentId, b.reason, instActor(req), requester === actor ? null : requester.userId);
    return reply.status(201).send({ id: r.id, status: r.status });
  });
}
