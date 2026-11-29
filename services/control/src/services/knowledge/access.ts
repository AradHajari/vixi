// Access requests (E1.4): ask a document's owner for access. Only documents in discoverable, non-restricted Spaces can
// be requested (others are "not found", so their existence never leaks). On approve the share is applied in the source
// when the connector supports it; the requester still needs the Space key (needsSpaceAccess tells the owner).
import type { AccessRequest } from "@hermes/protocol";
import { and, eq, sql } from "drizzle-orm";
import type { Ctx } from "../../context";
import { accessRequests, chunks, documents, sources, spaces, users } from "../../db/schema";
import { conflict, forbidden, notFound } from "../../lib/errors";
import { writeAudit } from "../audit";
import { notifyUser, workUrl } from "../notify";
import { canManageSpace, isUuid, type Principal, resolvePrincipal, spacesFor } from "./acl";
import { connectorFor } from "./connectors";
import { itemFromDoc } from "./ingest";
import { visibleDocuments } from "./search";

type Row = typeof accessRequests.$inferSelect;
const dto = (r: Row, extra: Partial<AccessRequest> = {}): AccessRequest => ({
  id: r.id, documentId: r.documentId, requesterId: r.requesterId, ownerId: r.ownerId, reason: r.reason, status: r.status,
  decidedAt: r.decidedAt?.toISOString() ?? null, createdAt: r.createdAt.toISOString(), ...extra,
});

export async function createAccessRequest(ctx: Ctx, p: Principal, documentId: string, reason: string, actor: string, onBehalfOf?: string | null): Promise<AccessRequest> {
  if (p.guest) throw forbidden("Guests can't request access to company documents");
  if (!isUuid(documentId)) throw notFound("Document not found");
  const [row] = await ctx.db.select({ d: documents, s: spaces }).from(documents).innerJoin(spaces, eq(spaces.id, documents.spaceId))
    .where(and(eq(documents.id, documentId), eq(documents.orgId, p.orgId), sql`${documents.deletedAt} is null`));
  const requestable = row && row.s.discoverable && !["restricted", "personal"].includes(row.s.kind)
    && row.s.classification !== "restricted" && row.d.classification !== "restricted";
  if (!row || !requestable) throw notFound("Document not found");
  if ((await visibleDocuments(ctx, [p], await spacesFor(ctx.db, p), [documentId])).has(documentId)) throw conflict("You can already open this document");
  const ownerId = row.d.ownerId ?? row.s.ownerId;
  const t = new Date(ctx.clock.now());
  const [created] = await ctx.db.insert(accessRequests).values({ orgId: p.orgId, requesterId: p.userId, documentId, ownerId, reason, status: "pending", createdAt: t })
    .onConflictDoNothing().returning();
  const r = created ?? (await ctx.db.select().from(accessRequests).where(and(eq(accessRequests.requesterId, p.userId), eq(accessRequests.documentId, documentId), eq(accessRequests.status, "pending"))))[0]!;
  if (created && ownerId) {
    await ctx.events.event(ownerId, "approval", { type: "access_request", id: r.id, requesterName: p.name, documentId, documentTitle: row.d.title, reason });
    // Email + push to the owner (the title is theirs to see; the requester only ever saw a redacted hint).
    await notifyUser(ctx, ownerId, {
      kind: "access_request", subject: `${p.name} asked for access to ${row.d.title}`, text: reason ? `"${reason.slice(0, 300)}"` : `${p.name} asked for access.`,
      url: workUrl(ctx, `approvals?accessRequest=${r.id}`), data: { accessRequestId: r.id, documentId },
    });
  }
  await writeAudit(ctx.db, { userId: p.userId, orgId: p.orgId, actor, action: "knowledge.access.request", target: documentId, onBehalfOf: onBehalfOf ?? null, meta: { requestId: r.id, ownerId } });
  return dto(r);
}

export async function listAccessRequests(ctx: Ctx, p: Principal) {
  const mine = await ctx.db.select().from(accessRequests).where(and(eq(accessRequests.orgId, p.orgId), eq(accessRequests.requesterId, p.userId)))
    .orderBy(sql`${accessRequests.createdAt} desc`).limit(100);
  const toDecide = await ctx.db.select({ r: accessRequests, title: documents.title, requester: users.name, spaceId: spaces.id, spaceName: spaces.name }).from(accessRequests)
    .innerJoin(documents, eq(documents.id, accessRequests.documentId)).innerJoin(users, eq(users.id, accessRequests.requesterId))
    .innerJoin(spaces, eq(spaces.id, documents.spaceId))
    .where(and(eq(accessRequests.orgId, p.orgId), eq(accessRequests.status, "pending"), eq(accessRequests.ownerId, p.userId)))
    .orderBy(sql`${accessRequests.createdAt} desc`).limit(100);
  return { mine: mine.map((r) => dto(r)), toDecide: toDecide.map((x) => ({ ...dto(x.r), documentTitle: x.title, requesterName: x.requester, spaceId: x.spaceId, spaceName: x.spaceName })) };
}

export async function decideAccessRequest(ctx: Ctx, p: Principal, id: string, approve: boolean, actor: string): Promise<AccessRequest> {
  if (!isUuid(id)) throw notFound("Request not found");
  const [row] = await ctx.db.select({ r: accessRequests, d: documents, s: spaces, src: sources }).from(accessRequests)
    .innerJoin(documents, eq(documents.id, accessRequests.documentId)).innerJoin(spaces, eq(spaces.id, documents.spaceId))
    .innerJoin(sources, eq(sources.id, documents.sourceId))
    .where(and(eq(accessRequests.id, id), eq(accessRequests.orgId, p.orgId)));
  if (!row) throw notFound("Request not found");
  if (row.r.ownerId !== p.userId && !(await canManageSpace(ctx.db, p, row.s))) throw forbidden("Only the document's owner can decide this");
  if (row.r.status !== "pending") throw conflict("This request was already decided");
  const t = new Date(ctx.clock.now());
  let sharedInSource = false;
  let needsSpaceAccess = false;
  if (approve) {
    const [requester] = await ctx.db.select().from(users).where(eq(users.id, row.r.requesterId));
    const connector = await connectorFor(ctx, row.src).catch(() => null);
    if (connector?.applyShare && requester) sharedInSource = await connector.applyShare(itemFromDoc(row.d), requester.email).catch(() => false);
    if (sharedInSource && requester) {
      // Mirror the new share now (the next sync confirms it from the source).
      const acl = row.d.sourceAcl ?? { publicInOrg: row.d.aclPublicInOrg, users: [], groups: [] };
      const users2 = [...new Set([...row.d.aclUsers, requester.id])];
      await ctx.db.transaction(async (tx) => {
        await tx.update(documents).set({ aclUsers: users2, sourceAcl: { ...acl, users: [...new Set([...acl.users, requester.email.toLowerCase()])] }, checkedAt: t }).where(eq(documents.id, row.d.id));
        await tx.update(chunks).set({ aclUsers: users2 }).where(eq(chunks.documentId, row.d.id));
      });
    }
    const rp = await resolvePrincipal(ctx.db, row.r.requesterId, p.orgId);
    needsSpaceAccess = !rp || !(await spacesFor(ctx.db, rp)).some((s) => s.id === row.s.id);
  }
  const [r] = await ctx.db.update(accessRequests).set({ status: approve ? "approved" : "denied", decidedAt: t, decidedBy: p.userId })
    .where(and(eq(accessRequests.id, id), eq(accessRequests.status, "pending"))).returning();
  if (!r) throw conflict("This request was already decided");
  await ctx.events.event(r.requesterId, "approval", { type: "access_request_decided", id: r.id, documentId: r.documentId, approved: approve, sharedInSource, needsSpaceAccess });
  await writeAudit(ctx.db, { userId: p.userId, orgId: p.orgId, actor, action: approve ? "knowledge.access.approve" : "knowledge.access.deny", target: r.documentId,
    meta: { requestId: r.id, requesterId: r.requesterId, sharedInSource, needsSpaceAccess, provider: row.src.provider } });
  return dto(r, { ...(approve ? { sharedInSource, needsSpaceAccess } : {}), spaceId: row.s.id, spaceName: row.s.name });
}

