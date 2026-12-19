import { sso } from "@better-auth/sso";
import { and, eq } from "drizzle-orm";
import { APIError, createAuthMiddleware, getSessionFromCtx, isAPIError } from "better-auth/api";
import { organization } from "better-auth/plugins";
import { getDb } from "@/db";
import { member, ssoProvider, user } from "@/db/schema/auth";
import { recordAudit, type AuditAction } from "./audit";
import { emails, sendInBackground } from "./email";
import { requestSync, requestTeamSkillsSync } from "./jobs";
import { logger } from "./logger";
import { membershipChanged } from "./org-membership";
import { entitledOrgSubscription, isAdminRole, memberUserIds, membershipOf, orgSettingsFor } from "./orgs";

/**
 * Better Auth wiring for organizations and single sign-on:
 *
 * - `organization`: organizations, roles (owner, admin, member) and email invitations. One
 *   organization per account (also a unique index on `member.user_id`).
 * - `sso`: OIDC and SAML providers bound to an organization, usable only for a domain the
 *   organization proved it owns (DNS TXT record). Signing in through a provider joins its
 *   organization as a member.
 * - `orgAuditHook`: one after-hook that records who did what for the organization's audit log and
 *   applies the membership side effects the plugins have no hook for (leaving).
 */

const ALREADY_IN_ORG = "ALREADY_IN_ORGANIZATION";
const alreadyInOrg = () =>
  new APIError("BAD_REQUEST", { code: ALREADY_IN_ORG, message: "This account already belongs to an organization. Leave it first." });

function baseUrl(): string {
  return new URL(process.env.VIXI_BASE_URL ?? "http://localhost").origin;
}

/** Members of the organization being deleted, so their agents converge once it is gone. */
const deleting = new Map<string, string[]>();

export function organizationPlugin() {
  return organization({
    allowUserToCreateOrganization: async (u) => u.emailVerified && !(await membershipOf(u.id)),
    organizationLimit: 1,
    membershipLimit: 5000,
    creatorRole: "owner",
    invitationExpiresIn: 7 * 24 * 60 * 60,
    cancelPendingInvitationsOnReInvite: true,
    requireEmailVerificationOnInvitation: true,
    sendInvitationEmail: async ({ id, email, organization: org, inviter }) => {
      const who = inviter.user.name || inviter.user.email;
      sendInBackground(emails.invite(email, org.name, who, `${baseUrl()}/invite/${encodeURIComponent(id)}`));
    },
    organizationHooks: {
      afterCreateOrganization: async ({ organization: org }) => {
        await orgSettingsFor(org.id);
      },
      beforeAddMember: async ({ user: u }) => {
        if (await membershipOf(u.id)) throw alreadyInOrg();
      },
      afterAddMember: async ({ member: m, organization: org }) => {
        await membershipChanged(org.id, m.userId, "org-joined");
      },
      beforeCreateInvitation: async ({ invitation }) => {
        const invitee = (await getDb().select({ id: user.id }).from(user).where(eq(user.email, invitation.email.toLowerCase())).limit(1))[0];
        const m = invitee ? await membershipOf(invitee.id) : null;
        if (m && m.orgId !== invitation.organizationId) {
          throw new APIError("BAD_REQUEST", { code: ALREADY_IN_ORG, message: "That person already belongs to another organization." });
        }
      },
      beforeAcceptInvitation: async ({ user: u }) => {
        if (await membershipOf(u.id)) throw alreadyInOrg();
      },
      afterAcceptInvitation: async ({ member: m, organization: org }) => {
        await membershipChanged(org.id, m.userId, "org-joined");
      },
      afterRemoveMember: async ({ member: m, organization: org }) => {
        await membershipChanged(org.id, m.userId, "org-left");
      },
      beforeDeleteOrganization: async ({ organization: org }) => {
        if (await entitledOrgSubscription(org.id)) {
          throw new APIError("BAD_REQUEST", { code: "TEAM_PLAN_ACTIVE", message: "Cancel the Team plan before deleting the organization." });
        }
        deleting.set(org.id, await memberUserIds(org.id));
      },
      afterDeleteOrganization: async ({ organization: org }) => {
        for (const userId of deleting.get(org.id) ?? []) await requestSync(userId, "org-deleted");
        deleting.delete(org.id);
        // Its team skills volume goes once no member agent mounts it (the job retries until then).
        await requestTeamSkillsSync(org.id);
      },
    },
  });
}

/** Email domain of an address, lowercased. */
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

/**
 * Every SSO sign-in: a verified provider bound to an organization makes the person a member (the
 * provider's domain proves they work there), then records the sign-in for that organization.
 */
export async function ssoSignedIn(u: { id: string; email: string }, provider: { providerId: string; organizationId?: string | null; domain: string; domainVerified?: boolean | null }): Promise<void> {
  const orgId = provider.organizationId;
  if (!orgId || !provider.domainVerified || !domainMatches(u.email, provider.domain)) return;
  const db = getDb();
  // The organization proved it owns the email domain (DNS) and its IdP vouches for the address.
  await db.update(user).set({ emailVerified: true }).where(and(eq(user.id, u.id), eq(user.emailVerified, false)));
  let m = await membershipOf(u.id);
  if (!m) {
    const inserted = await db
      .insert(member)
      .values({ id: crypto.randomUUID(), organizationId: orgId, userId: u.id, role: "member", createdAt: new Date() })
      .onConflictDoNothing()
      .returning({ id: member.id });
    if (inserted[0]) {
      await recordAudit({ userId: u.id, orgId, action: "member.joined", data: { via: "sso", provider: provider.providerId } });
      await membershipChanged(orgId, u.id, "org-joined");
    }
    m = await membershipOf(u.id);
  }
  if (m?.orgId !== orgId) {
    logger.warn({ userId: u.id, orgId, provider: provider.providerId }, "sso: signed in through another organization's provider");
    return;
  }
  await recordAudit({ userId: u.id, orgId, action: "auth.sign_in", data: { method: "sso", provider: provider.providerId } });
}

export function ssoPlugin() {
  return sso({
    domainVerification: { enabled: true, tokenPrefix: "vixi-sso" },
    // Membership comes from ssoSignedIn, which keeps the one-organization rule and the side effects.
    organizationProvisioning: { disabled: true },
    provisionUserOnEveryLogin: true,
    provisionUser: async ({ user: u, provider }) => {
      await ssoSignedIn(u, provider);
    },
    // Only organization admins register providers (and only for their organization, below).
    providersLimit: async (u) => {
      const m = await membershipOf(u.id);
      return m && isAdminRole(m.role) ? 5 : 0;
    },
  });
}

/** Sign-in method from the Better Auth route that created a session. */
const SIGN_IN_METHODS: Record<string, string> = {
  "/sign-in/email": "password",
  "/sign-in/email-otp": "email_code",
  "/passkey/verify-authentication": "passkey",
  "/callback/:id": "social",
  "/verify-email": "email_link",
  "/sign-up/email": "sign_up",
  "/vixi/web-session": "app_link",
};

/** `databaseHooks.session.create.after`: a sign-in by an organization member is audited. */
export async function sessionCreated(session: { userId: string; ipAddress?: string | null; userAgent?: string | null }, path: string | undefined): Promise<void> {
  // SSO sign-ins are recorded by ssoSignedIn, after the provider's organization is joined.
  if (path?.startsWith("/sso/")) return;
  const m = await membershipOf(session.userId);
  if (!m) return;
  await recordAudit({
    userId: session.userId,
    orgId: m.orgId,
    action: "auth.sign_in",
    data: { method: (path && SIGN_IN_METHODS[path]) ?? path ?? "unknown", ip: session.ipAddress ?? null, userAgent: session.userAgent ?? null },
  });
}

type Returned = Record<string, unknown> | null | undefined;

function obj(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
}

function str(v: unknown): string | null {
  return typeof v === "string" ? v : null;
}

/** For each audited route: the organization and the event, from the request body and the result. */
const AUDITED: Record<string, (body: Record<string, unknown>, out: Record<string, unknown>, actorOrg: string | null) => { orgId: string | null; action: AuditAction; data: Record<string, unknown> } | null> = {
  "/organization/create": (_b, out) => ({ orgId: str(out.id), action: "org.created", data: { name: out.name, slug: out.slug } }),
  "/organization/update": (b, out) => ({ orgId: str(out.id) ?? str(b.organizationId), action: "org.updated", data: { changes: Object.keys(obj(b.data)) } }),
  "/organization/delete": (b) => ({ orgId: str(b.organizationId), action: "org.deleted", data: {} }),
  "/organization/invite-member": (_b, out) => ({ orgId: str(out.organizationId), action: "member.invited", data: { email: out.email, role: out.role, invitation: out.id } }),
  "/organization/cancel-invitation": (_b, out) => ({ orgId: str(out.organizationId), action: "member.invitation_cancelled", data: { email: out.email, invitation: out.id } }),
  "/organization/reject-invitation": (_b, out) => {
    const inv = obj(out.invitation);
    return { orgId: str(inv.organizationId), action: "member.invitation_rejected", data: { email: inv.email, invitation: inv.id } };
  },
  "/organization/accept-invitation": (_b, out) => {
    const inv = obj(out.invitation);
    return { orgId: str(inv.organizationId), action: "member.joined", data: { via: "invitation", invitation: inv.id, role: obj(out.member).role } };
  },
  "/organization/remove-member": (_b, out) => {
    const m = obj(out.member);
    return { orgId: str(m.organizationId), action: "member.removed", data: { member: m.userId, role: m.role } };
  },
  "/organization/leave": (_b, out) => ({ orgId: str(out.organizationId), action: "member.left", data: { role: out.role } }),
  "/organization/update-member-role": (b, out) => {
    const m = obj(out.member ?? out);
    return { orgId: str(m.organizationId), action: "member.role_changed", data: { member: m.userId, role: b.role } };
  },
  "/sso/register": (b, out) => ({ orgId: str(out.organizationId) ?? str(b.organizationId), action: "sso.provider_registered", data: { provider: b.providerId, domain: b.domain, type: b.samlConfig ? "saml" : "oidc" } }),
  "/sso/update-provider": (b, _o, org) => ({ orgId: org, action: "sso.provider_updated", data: { provider: b.providerId } }),
  "/sso/delete-provider": (b, _o, org) => ({ orgId: org, action: "sso.provider_deleted", data: { provider: b.providerId } }),
  "/sso/verify-domain": (b, _o, org) => ({ orgId: org, action: "sso.domain_verified", data: { provider: b.providerId } }),
};

export const orgAuditHook = createAuthMiddleware(async (ctx) => {
  const route = ctx.path ? AUDITED[ctx.path] : undefined;
  if (!route) return;
  const returned = ctx.context.returned as Returned | Error;
  if (isAPIError(returned) || returned instanceof Error) return;
  const session = await getSessionFromCtx(ctx);
  const actor = session?.user.id ?? null;
  const actorOrg = actor ? ((await membershipOf(actor))?.orgId ?? null) : null;
  const event = route(obj(ctx.body), obj(returned), actorOrg);
  if (!event?.orgId) return;
  try {
    await recordAudit({ userId: actor, orgId: event.orgId, action: event.action, data: event.data });
    // Leaving has no plugin hook: the agent drops the organization's policy and the seats follow.
    if (ctx.path === "/organization/leave" && actor) await membershipChanged(event.orgId, actor, "org-left");
  } catch (err) {
    logger.error({ err, path: ctx.path }, "orgs: audit write failed");
  }
});

/** `/sso/register` must name the caller's organization: every provider belongs to one. */
export const ssoRegisterGuard = createAuthMiddleware(async (ctx) => {
  if (ctx.path !== "/sso/register") return;
  const orgId = str(obj(ctx.body).organizationId);
  if (!orgId) throw new APIError("BAD_REQUEST", { message: "A single sign-on provider must belong to an organization." });
});

/** The providers of an organization, for its admin page. Secrets never leave the server. */
export async function orgProviders(orgId: string) {
  const rows = await getDb()
    .select({ providerId: ssoProvider.providerId, issuer: ssoProvider.issuer, domain: ssoProvider.domain, domainVerified: ssoProvider.domainVerified, saml: ssoProvider.samlConfig })
    .from(ssoProvider)
    .where(and(eq(ssoProvider.organizationId, orgId)));
  return rows.map((r) => ({ providerId: r.providerId, issuer: r.issuer, domain: r.domain, domainVerified: Boolean(r.domainVerified), type: r.saml ? ("saml" as const) : ("oidc" as const) }));
}
