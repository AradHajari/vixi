import { createHmac, randomUUID } from "node:crypto";
import { scim } from "@better-auth/scim";
import { and, eq } from "drizzle-orm";
import { APIError, createAuthMiddleware } from "better-auth/api";
import type { BetterAuthPlugin } from "better-auth";
import { getDb } from "@/db";
import { ssoProvider, user } from "@/db/schema/auth";
import { recordAudit } from "./audit";
import { logger } from "./logger";
import { membershipChanged } from "./org-membership";
import { membershipOf } from "./orgs";

/**
 * SCIM 2.0 directory sync for organizations, on Better Auth's own SCIM plugin (`@better-auth/scim`):
 * Users, Groups, filters, PATCH, discovery and the connection and credential catalog are its. Vixi
 * adds only the mapping onto organizations:
 *
 * - A connection belongs to one organization (`provisioningDomainId` = the organization id). Owners
 *   and admins create, rotate, revoke and disconnect it on the organization page
 *   (`/api/org/scim`); the bearer token is shown once.
 * - An active SCIM user is a member of that organization (role `member`; roles stay managed in
 *   Vixi). Deactivating or deleting them removes the membership and signs them out everywhere
 *   (the plugin drops their sessions). Owners are never removed by the directory.
 * - The one-organization rule holds: someone in another organization is refused (409).
 * - An existing Vixi account is linked only when the address is verified and its domain is one the
 *   organization proved it owns (SSO domain), or they are already a member. Otherwise the request is
 *   refused rather than taking over an account by email.
 * - Joins and removals reach the member's agent (policy, plan) and the Team seat count, and are in
 *   the audit log with `via: "scim"`. Those side effects run after the SCIM transaction commits.
 */

export const SCIM_PATH = "/scim/v2";
export const SCIM_SCOPES = ["scim.users.read", "scim.users.write", "scim.groups.read", "scim.groups.write"] as const;
/** How long a directory token is valid; the admin rotates before then. */
export const SCIM_TOKEN_DAYS = 365;

function domainOf(email: string): string {
  return email.slice(email.lastIndexOf("@") + 1).toLowerCase();
}

function domainMatches(email: string, providerDomains: string): boolean {
  const d = domainOf(email);
  return providerDomains
    .split(",")
    .map((x) => x.trim().toLowerCase())
    .some((p) => p && (d === p || d.endsWith(`.${p}`)));
}

/** The domains an organization proved it owns (verified SSO providers). */
export async function verifiedDomains(orgId: string): Promise<string[]> {
  const rows = await getDb()
    .select({ domain: ssoProvider.domain })
    .from(ssoProvider)
    .where(and(eq(ssoProvider.organizationId, orgId), eq(ssoProvider.domainVerified, true)));
  return rows.map((r) => r.domain);
}

const conflict = (message: string) => new APIError("CONFLICT", { message });

/**
 * Create a new account, or link the existing one for this address when that is safe. Runs before
 * the plugin's transaction.
 */
export async function resolveScimUser(orgId: string, email: string): Promise<{ action: "create" } | { action: "link"; userId: string; profile: "preserve" }> {
  const address = email.trim().toLowerCase();
  const existing = (await getDb().select({ id: user.id, emailVerified: user.emailVerified }).from(user).where(eq(user.email, address)).limit(1))[0];
  if (!existing) return { action: "create" };
  const m = await membershipOf(existing.id);
  if (m && m.orgId !== orgId) throw conflict("This person already belongs to another organization in Vixi.");
  if (m) return { action: "link", userId: existing.id, profile: "preserve" };
  const owned = existing.emailVerified && (await verifiedDomains(orgId)).some((d) => domainMatches(address, d));
  if (!owned) {
    throw conflict("A Vixi account already uses this email. Verify the email domain for single sign-on, or invite them from the organization page.");
  }
  return { action: "link", userId: existing.id, profile: "preserve" };
}

/** Membership changes waiting for their transaction to commit. */
type Pending = { orgId: string; userId: string; change: "joined" | "removed" };
const pending: Pending[] = [];

/** Apply the side effects of committed SCIM membership changes (agent sync, seats, audit). */
export async function flushScimChanges(): Promise<void> {
  const batch = pending.splice(0);
  for (const p of batch) {
    // The transaction may have rolled back: act only on what the database now says.
    const m = await membershipOf(p.userId);
    const isMember = m?.orgId === p.orgId;
    if ((p.change === "joined") !== isMember) continue;
    try {
      await recordAudit({ userId: null, orgId: p.orgId, action: p.change === "joined" ? "member.joined" : "member.removed", data: { member: p.userId, via: "scim" } });
      await membershipChanged(p.orgId, p.userId, p.change === "joined" ? "org-joined" : "org-left");
    } catch (err) {
      logger.error({ err, orgId: p.orgId }, "scim: membership side effects failed");
    }
  }
}

interface TxAdapter {
  findOne<T>(q: { model: string; where: { field: string; value: string }[] }): Promise<T | null>;
  findMany<T>(q: { model: string; where: { field: string; value: string }[]; limit?: number }): Promise<T[]>;
  create<T extends Record<string, unknown>>(q: { model: string; data: Record<string, unknown> }): Promise<T>;
  delete(q: { model: string; where: { field: string; value: string }[] }): Promise<void>;
}

/** Make the user's organization membership match the directory, inside the SCIM transaction. */
export async function projectMembership(db: TxAdapter, orgId: string, userId: string, active: boolean): Promise<void> {
  const rows = await db.findMany<{ id: string; organizationId: string; role: string }>({ model: "member", where: [{ field: "userId", value: userId }], limit: 2 });
  const here = rows.find((r) => r.organizationId === orgId);
  if (active) {
    if (here) return;
    if (rows.length) throw conflict("This person already belongs to another organization in Vixi.");
    await db.create({ model: "member", data: { id: randomUUID(), organizationId: orgId, userId, role: "member", createdAt: new Date() } });
    pending.push({ orgId, userId, change: "joined" });
    return;
  }
  if (!here) return;
  if (here.role.split(",").some((r) => r.trim() === "owner")) {
    logger.warn({ orgId, userId }, "scim: an owner was deactivated in the directory; membership kept");
    return;
  }
  await db.delete({ model: "member", where: [{ field: "id", value: here.id }] });
  pending.push({ orgId, userId, change: "removed" });
}

/** Never under 32 characters; separate from every other use of the auth secret. */
function credentialHashSecret(): string {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret) throw new Error("BETTER_AUTH_SECRET is not set");
  return createHmac("sha256", secret).update("vixi:scim-credentials:v1").digest("hex");
}

/** Better Auth's SCIM plugin, configured for Vixi organizations. */
export function scimPlugin() {
  return scim({
    connections: [],
    managedConnections: { credentialHashSecret: credentialHashSecret(), maxActiveCredentials: 2 },
    identity: {
      resolveUser: ({ provisioningDomainId, resource }) => resolveScimUser(provisioningDomainId, resource.primaryEmail),
    },
    projection: {
      reconcileUser: ({ provisioningDomainId, userId, active }, { database }) =>
        projectMembership(database as unknown as TxAdapter, provisioningDomainId, userId, active),
    },
    compatibility: { microsoftEntra: { acceptLegacyGroupSchema: true } },
  });
}

/** Runs the committed changes' side effects after every SCIM request. */
export function scimEvents(): BetterAuthPlugin {
  return {
    id: "vixi-scim-events",
    hooks: {
      after: [
        {
          matcher: (ctx) => ctx.path?.startsWith(SCIM_PATH) === true,
          handler: createAuthMiddleware(async () => {
            await flushScimChanges();
          }),
        },
      ],
    },
  };
}
