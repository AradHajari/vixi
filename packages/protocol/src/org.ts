// Vixi AI for Work: orgs, roles, permissions, plans (docs/enterprise/CONTRACT.md §1.1, §2). Prices are USD cents.
import { z } from "zod";

/** `error.details.reason` of a `not_verified` from domain verification; clients localise by it. */
export const DNS_TXT_MISSING = "dns_txt_missing";

export const ORG_KINDS = ["company", "school"] as const;
export type OrgKind = (typeof ORG_KINDS)[number];
export const OrgKindSchema = z.enum(ORG_KINDS);

export const COMPANY_ROLES = ["owner", "admin", "security_admin", "billing_admin", "member", "guest", "viewer"] as const;
/** Education roles: valid only in orgs with kind='school' (shared with the Education build, packages/protocol/src/edu.ts). */
export const SCHOOL_ROLES = ["school_admin", "teacher", "student", "guardian"] as const;
export const ROLES = [...COMPANY_ROLES, ...SCHOOL_ROLES] as const;
export type Role = (typeof ROLES)[number];
export const RoleSchema = z.enum(ROLES);

export const MEMBERSHIP_STATUSES = ["active", "invited", "suspended"] as const;
export type MembershipStatus = (typeof MEMBERSHIP_STATUSES)[number];

export const PERMISSIONS = [
  "org.manage", "members.manage", "members.read", "billing.manage", "audit.read", "policy.manage",
  "spaces.create", "agents.create", "agents.manage", "workflows.create", "workflows.read", "knowledge.ask", "chat.personal",
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const ALL: string[] = [...PERMISSIONS];
const ADMIN = ALL.filter((p) => p !== "billing.manage");
const MEMBER = ["members.read", "spaces.create", "agents.create", "workflows.create", "workflows.read", "knowledge.ask", "chat.personal"];

/**
 * Base permissions per role. A plain object so other modules (e.g. edu.ts) can extend it with
 * `mergeRolePermissions`; guards always read this map, never a copy.
 */
export const ROLE_PERMISSIONS: Record<Role, string[]> = {
  owner: [...ALL],
  admin: [...ADMIN],
  security_admin: ["members.read", "audit.read", "policy.manage", "workflows.read", "knowledge.ask", "chat.personal"],
  billing_admin: ["members.read", "billing.manage", "knowledge.ask", "chat.personal"],
  member: [...MEMBER],
  guest: ["knowledge.ask", "chat.personal"],
  viewer: ["knowledge.ask"],
  school_admin: [...ADMIN],
  teacher: ["knowledge.ask", "chat.personal", "spaces.create", "agents.create"],
  student: ["knowledge.ask", "chat.personal"],
  guardian: ["knowledge.ask"],
};

/** Adds permission strings to roles (deduplicated, in place). */
export function mergeRolePermissions(extra: Partial<Record<Role, string[]>>) {
  for (const [role, perms] of Object.entries(extra) as Array<[Role, string[]]>) {
    const cur = ROLE_PERMISSIONS[role];
    for (const p of perms) if (!cur.includes(p)) cur.push(p);
  }
}

export const permissionsFor = (role: Role): string[] => [...ROLE_PERMISSIONS[role]];
export const hasPermission = (role: Role, perm: string) => ROLE_PERMISSIONS[role].includes(perm);
export const roleAllowedFor = (role: Role, kind: OrgKind) =>
  kind === "school" ? true : (COMPANY_ROLES as readonly string[]).includes(role);

/** Roles that never use a paid seat. Agent users never count either. */
export const SEAT_FREE_ROLES: readonly Role[] = ["viewer", "guardian"];
export const usesSeat = (role: Role) => !SEAT_FREE_ROLES.includes(role);

// ---- plans

export const ORG_PLAN_IDS = ["team", "business", "enterprise"] as const;
export type OrgPlanId = (typeof ORG_PLAN_IDS)[number];
export const OrgPlanIdSchema = z.enum(ORG_PLAN_IDS);
export type SelfServeOrgPlan = Exclude<OrgPlanId, "enterprise">;
export const ORG_CURRENCY = "USD";

export interface OrgPlanDef {
  id: OrgPlanId; name: string;
  /** Per seat per month; `year` is the monthly equivalent when billed annually (two months free). null = custom. */
  seatPriceCents: { month: number; year: number } | null;
  /** Pooled model + compute credits per paid seat per month (the org's LiteLLM team budget). */
  pooledCreditsCents: number;
  /**
   * Models org members' (and AI teammates') LiteLLM keys get while they hold a paid seat; internal (control + instance),
   * like the consumer plans' `models` in billing.ts. Free viewer seats keep their personal plan's models.
   */
  models: { default: string; allowed: readonly string[] };
  minSeats: number; maxSeats: number | null; selfServe: boolean;
}
const SONNET_HAIKU = ["gemini-3.8-flash"] as const;   // org plans: Fast = default = gemini-3.8-flash (carbon retired 2026-11-23)
export const ORG_PLANS: readonly OrgPlanDef[] = [
  {
    id: "team", name: "Team", seatPriceCents: { month: 2000, year: 1700 }, pooledCreditsCents: 800,
    models: { default: "gemini-3.8-flash", allowed: SONNET_HAIKU }, minSeats: 2, maxSeats: 75, selfServe: true,
  },
  {
    id: "business", name: "Business", seatPriceCents: { month: 5000, year: 4200 }, pooledCreditsCents: 2500,
    models: { default: "gemini-3.8-flash", allowed: SONNET_HAIKU }, minSeats: 1, maxSeats: 1000, selfServe: true,
  },
  // Custom contract; defaults match Business until the contract says otherwise.
  {
    id: "enterprise", name: "Enterprise", seatPriceCents: null, pooledCreditsCents: 2500,
    models: { default: "gemini-3.8-flash", allowed: SONNET_HAIKU }, minSeats: 1, maxSeats: null, selfServe: false,
  },
];
export const orgPlanDef = (id: OrgPlanId) => ORG_PLANS.find((p) => p.id === id)!;
/** Features that start at Business (pricing and trust pages): SSO + SCIM, data loss prevention, audit export. */
export type OrgFeature = "sso" | "dlp" | "auditExport";
/** The first plan that includes each feature (the UI's plan lock and "Business" badge). */
export const ORG_FEATURE_PLAN: Readonly<Record<OrgFeature, OrgPlanId>> = { sso: "business", dlp: "business", auditExport: "business" };
export const orgHasFeature = (plan: OrgPlanId, f: OrgFeature) => ORG_PLAN_IDS.indexOf(plan) >= ORG_PLAN_IDS.indexOf(ORG_FEATURE_PLAN[f]);
export const orgUpgradeMessage = (f: OrgFeature) =>
  `${{ sso: "SSO and SCIM", dlp: "Data loss prevention", auditExport: "Audit export" }[f]} ${f === "sso" ? "are" : "is"} included from Business. Upgrade your organization's plan to use ${f === "sso" ? "them" : "it"}.`;
/** Team includes 3 AI teammates; Business and Enterprise are unlimited. */
export const TEAM_MAX_AGENTS = 3;
/** Pooled credits per paid seat per month for a plan, in USD cents. */
export const pooledCreditsCents = (plan: OrgPlanId) => orgPlanDef(plan).pooledCreditsCents;
/** The models an org plan grants (default + allowed). */
export const orgPlanModels = (plan: OrgPlanId) => orgPlanDef(plan).models;
/** Price per seat for one billing period (a year is 12 × the annual monthly price). */
export function orgSeatPriceCents(plan: SelfServeOrgPlan, interval: "month" | "year"): number {
  const p = orgPlanDef(plan).seatPriceCents!;
  return interval === "month" ? p.month : p.year * 12;
}
export const orgLookupKey = (plan: SelfServeOrgPlan, interval: "month" | "year") => `work_${plan}_${interval === "month" ? "monthly" : "yearly"}`;

/** Caps are on by default; overage is off by default. */
export const DEFAULT_ORG_SETTINGS = { caps: { enabled: true, overage: false }, retentionDays: 90, allowGuest: true } as const;

// ---- validators

const Name = z.string().trim().min(1).max(80);
export const DomainName = z.string().trim().toLowerCase().max(253).regex(/^(?!-)[a-z0-9-]{1,63}(\.[a-z0-9-]{1,63})+$/, "a domain like example.com");

export const CreateOrgBody = z.object({ name: Name, domain: DomainName.optional(), kind: OrgKindSchema.optional() });
export type CreateOrgBody = z.infer<typeof CreateOrgBody>;
/** The only org settings the generic PATCH may write. DLP, browser domains, kill switch and SSO break-glass have their own guarded routes. */
export const PatchOrgSettings = z.object({
  caps: z.object({ enabled: z.boolean(), overage: z.boolean() }).strict(),
  meetings: z.object({ autoJoin: z.enum(["off", "own_meetings", "internal_only", "all"]) }).strict(),
  allowGuest: z.boolean(),
  approvalTtlHours: z.number().int().min(1).max(24 * 14),
  /** Owner only (enforced in the route): shortening it purges audit history. */
  retentionDays: z.number().int().min(30).max(3650),
}).partial().strict();
export const PatchOrgBody = z.object({ name: Name.optional(), settings: PatchOrgSettings.optional() }).strict();
export type PatchOrgBody = z.infer<typeof PatchOrgBody>;
export const InviteBody = z.object({
  emails: z.array(z.string().trim().toLowerCase().email().max(254)).min(1).max(100),
  role: RoleSchema.refine((r) => r !== "owner", "owners can't be invited").default("member"),
  groupIds: z.array(z.string().uuid()).max(50).default([]),
});
export type InviteBody = z.infer<typeof InviteBody>;
export const PatchMemberBody = z.object({ role: RoleSchema.optional(), status: z.enum(["active", "suspended"]).optional() });
export type PatchMemberBody = z.infer<typeof PatchMemberBody>;
export const GroupBody = z.object({ name: Name, parentId: z.string().uuid().nullable().optional() });
export type GroupBody = z.infer<typeof GroupBody>;
export const PatchGroupBody = z.object({ name: Name.optional(), parentId: z.string().uuid().nullable().optional() });
export type PatchGroupBody = z.infer<typeof PatchGroupBody>;
export const GroupMembersBody = z.object({ userIds: z.array(z.string().uuid()).max(5000) });
export const DomainBody = z.object({ domain: DomainName, autoJoin: z.boolean().default(true) });
export const OrgCheckoutBody = z.object({
  plan: OrgPlanIdSchema, seats: z.number().int().min(1).max(100_000), interval: z.enum(["month", "year"]).default("month"),
});
export type OrgCheckoutBody = z.infer<typeof OrgCheckoutBody>;
/**
 * `POST /orgs/current/billing/confirm`: after the first invoice is paid in the browser (Stripe.js `confirmPayment` with
 * the checkout's client secret), control re-reads the subscription and applies the seats. `fake` is the test-mode
 * stand-in for that payment (fake processor only): `complete` pays the invoice, `fail` declines it (402).
 */
export const OrgCheckoutConfirmBody = z.object({ fake: z.enum(["complete", "fail"]).optional() }).strict();
export type OrgCheckoutConfirmBody = z.infer<typeof OrgCheckoutConfirmBody>;

// ---- API responses

export interface Org {
  id: string; name: string; slug: string; kind: OrgKind; plan: OrgPlanId; seats: number;
  settings: Record<string, unknown>; createdAt: string;
}
export interface Membership { orgId: string; userId: string; role: Role; status: MembershipStatus; createdAt: string }
export interface SeatUsage { total: number; used: number; available: number }
export interface OrgUsage { members: number; viewers: number; agents: number; pendingInvites: number }
export interface OrgCurrent {
  org: Org; membership: Membership; permissions: string[]; seats: SeatUsage; usage: OrgUsage;
  /** The strictest approval mode the org's policies (org, role, groups) allow this person; null = no ceiling set.
   *  Personal settings can only be stricter (policy evaluate enforces it either way). */
  approvalCeiling: "manual" | "smart" | "auto" | null;
}
export interface OrgMember {
  userId: string; email: string; name: string; kind: "person" | "agent"; role: Role; status: MembershipStatus;
  groupIds: string[]; createdAt: string;
}
/**
 * A pending invite as admins (members.manage) see it. `url` is the accept link (sealed at rest, so it can be copied
 * again); null for invites that predate sealing: Resend gives those a new link. `expired` marks recently expired,
 * never-accepted invites (Resend revives them).
 */
export interface OrgInvite {
  id: string; email: string; role: Role; groupIds: string[]; expiresAt: string; acceptedAt: string | null;
  url: string | null; createdAt: string; invitedByName?: string | null; expired?: boolean;
  /** Set on create / resend: whether an email actually went out (false: no email provider or the send failed). */
  emailed?: boolean;
}
/** `invited[]` always carries the accept link and whether the email went out, so the inviter can share it themselves. */
export interface InviteResult { invited: Array<OrgInvite & { url: string; emailed: boolean }>; skipped: Array<{ email: string; reason: "already_member" | "agent" | "pending" }> }
/** An invite addressed to the signed-in person's verified email (`GET /v1/invites/mine`); never carries the token. */
export interface MyInvite { id: string; orgId: string; orgName: string; orgKind: OrgKind; role: Role; inviterName: string | null; expiresAt: string }
/** 402 upgrade_required `details` when an invite needs more paid seats than are free. */
export interface SeatShortage { reason: "seats"; used: number; total: number; needed: number; plan: OrgPlanId }
export interface OrgGroup { id: string; name: string; parentId: string | null; externalId: string | null; memberIds: string[]; createdAt: string }
export interface OrgDomain { domain: string; verifiedAt: string | null; autoJoin: boolean; txtRecord: string }
/** DNS TXT proof for a claimed domain. New records use DOMAIN_VERIFY_PREFIX; records published before the rename still verify. */
export const DOMAIN_VERIFY_PREFIX = "vixi-verify";
const LEGACY_DOMAIN_VERIFY_PREFIXES = ["tavix-verify"] as const;
export const domainTxtRecord = (token: string) => `${DOMAIN_VERIFY_PREFIX}=${token}`;
/** True when any TXT record (chunks joined, trimmed) proves `token`, under the current or a retired prefix. */
export function txtProvesDomain(records: string[][], token: string): boolean {
  const ok = new Set([DOMAIN_VERIFY_PREFIX, ...LEGACY_DOMAIN_VERIFY_PREFIXES].map((p) => `${p}=${token}`));
  return records.some((chunks) => ok.has(chunks.join("").trim()));
}
export interface OrgBilling {
  plan: OrgPlanId; interval: "month" | "year" | null; status: string | null; seats: number; seatsUsed: number;
  seatPriceCents: number | null; currency: typeof ORG_CURRENCY; pooledCreditsCents: number;
  caps: { enabled: boolean; overage: boolean }; currentPeriodEnd: string | null;
}
export interface OrgCheckoutResult {
  subscriptionId: string; status: string; clientSecret: string | null; publishableKey: string | null;
  amountCents: number; currency: typeof ORG_CURRENCY;
}
