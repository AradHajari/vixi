// Platform-admin org deletion (staging cleanup of eval orgs; E5.4). Soft delete: the org row keeps `deleted_at` (every
// org lookup already skips deleted orgs), memberships are suspended, people go back to their personal account (org
// detached, personal plan models), AI teammates are retired and cut off (devices revoked, instance asleep), delegations
// revoked, pending invites dropped. Data (documents, audit) stays for the retention jobs. Audited as `org.delete`.
import { and, eq, isNull, sql } from "drizzle-orm";
import type { Ctx } from "../context";
import { agents, auditExports, invites, memberships, orgs, users } from "../db/schema";
import { conflict, notFound } from "../lib/errors";
import { cutOff } from "./agents";
import { writeAudit } from "./audit";
import { applyEntitlements } from "./entitlements";
import { detachOrgKey } from "./litellm";

export async function adminDeleteOrg(ctx: Ctx, orgId: string, confirmSlug: string, by: { userId: string; actor: string }) {
  const [o] = await ctx.db.select().from(orgs).where(eq(orgs.id, orgId));
  if (!o) throw notFound("Organization not found");
  if (o.deletedAt) throw conflict("This organization is already deleted");
  if (confirmSlug !== o.slug) throw conflict(`Pass confirm=${o.slug} to delete this organization`);
  const t = new Date(ctx.clock.now());
  const members = await ctx.db.select({ id: users.id, kind: users.kind }).from(memberships).innerJoin(users, eq(users.id, memberships.userId))
    .where(eq(memberships.orgId, orgId));
  await ctx.db.transaction(async (tx) => {
    await tx.update(orgs).set({ deletedAt: t }).where(and(eq(orgs.id, orgId), isNull(orgs.deletedAt)));
    await tx.update(memberships).set({ status: "suspended" }).where(eq(memberships.orgId, orgId));
    await tx.update(users).set({ orgId: null }).where(and(eq(users.orgId, orgId), eq(users.kind, "person")));
    await tx.update(agents).set({ stage: "retired", updatedAt: t }).where(eq(agents.orgId, orgId));
    await tx.execute(sql`update delegations set revoked_at = ${t.toISOString()}::timestamptz where org_id = ${orgId} and revoked_at is null`);
    await tx.delete(invites).where(and(eq(invites.orgId, orgId), isNull(invites.acceptedAt)));
    // Its audit log stops streaming to the org's SIEM (the scheduler only picks active/failing exports).
    await tx.update(auditExports).set({ status: "paused", lastError: "organization deleted" }).where(eq(auditExports.orgId, orgId));
  });
  for (const m of members) {
    if (m.kind === "agent") await cutOff(ctx, m.id, by.actor, "organization deleted", { final: true }).catch((err) => ctx.log.warn({ err: String(err), userId: m.id }, "agent cut-off failed"));
    await detachOrgKey(ctx, m.id, orgId).catch(() => false);
    if (m.kind === "person") await applyEntitlements(ctx, m.id, by.actor).catch((err) => ctx.log.warn({ err: String(err), userId: m.id }, "revert model entitlements failed"));
  }
  await ctx.orchestrator.refreshInstance(members.map((m) => m.id));
  await writeAudit(ctx.db, { userId: by.userId, orgId, actor: by.actor, action: "org.delete", target: orgId, meta: { slug: o.slug, members: members.length } });
  return { orgId, slug: o.slug, deletedAt: t.toISOString(), members: members.length };
}
