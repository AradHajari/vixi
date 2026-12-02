// The plan a user is entitled to right now (docs/BILLING.md, docs/runbooks/in-app-purchases.md), computed from our
// tables only (no processor/store calls), so the orchestrator, settings gates and the instance settings endpoint can
// all use it cheaply. Sources: the website subscription (Stripe, `subscriptions`) and App Store / Google Play
// subscriptions (`subscription_sources`); the plan is the highest entitled one (effectivePlanOf, @hermes/protocol). A QA
// comp (`subscription_sources` provider "qa", services/qa-comp.ts) grants a complimentary plan until it expires.
import {
  effectivePlanOf, hasFeature, ORG_PLAN_IDS, orgPlanModels, PLAN_IDS, PLAN_RANK, planDef, sourceEntitles, upgradeMessage, usesSeat, type GatedFeature, type OrgPlanId,
  type PlanId, type PlanSource, type Role, type SubscriptionProvider,
} from "@hermes/protocol";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import type { Db } from "../db";
import { memberships, orgBilling, orgs, subscriptionSources, subscriptions, users } from "../db/schema";
import { HttpError } from "../lib/errors";
import { selfHosted } from "../lib/server-identity";

/** Processor statuses that keep the paid plan (past_due = Stripe is retrying the renewal). */
export const ENTITLED_STATUSES = new Set(["trialing", "active", "past_due"]);

export type SubscriptionRow = typeof subscriptions.$inferSelect;

export async function latestSubscription(db: Db, userId: string): Promise<SubscriptionRow | null> {
  const [row] = await db.select().from(subscriptions).where(eq(subscriptions.userId, userId)).orderBy(desc(subscriptions.createdAt)).limit(1);
  return row ?? null;
}

/** The subscription that currently grants a plan, if any (a newer incomplete one doesn't hide an older active one). */
export async function entitledSubscription(db: Pick<Db, "select">, userId: string): Promise<SubscriptionRow | null> {
  const rows = await db.select().from(subscriptions).where(eq(subscriptions.userId, userId)).orderBy(desc(subscriptions.createdAt)).limit(10);
  return rows.find((r) => ENTITLED_STATUSES.has(r.status)) ?? null;
}

export type SourceRow = typeof subscriptionSources.$inferSelect;
/** An App Store / Google Play row (not a QA comp). */
export type StoreRow = SourceRow & { provider: SubscriptionProvider };

/** `subscription_sources.provider` of a complimentary QA plan (ops CLI comp-test-plan, services/qa-comp.ts). */
export const QA_COMP_PROVIDER = "qa";
export const isStoreRow = (r: SourceRow): r is StoreRow => r.provider !== QA_COMP_PROVIDER;

/** A plan source: the website subscription row or a store row, in the shape effectivePlanOf takes. */
export type EntSource = PlanSource & ({ kind: "stripe"; row: SubscriptionRow } | { kind: "store"; row: StoreRow });

/** Stripe's status is authoritative (webhooks + reconcile keep it current), so no expiry is applied to it here. */
export function stripeSource(row: SubscriptionRow): EntSource {
  return { kind: "stripe", row, provider: "stripe", plan: row.plan, status: row.status === "past_due" ? "grace" : row.status === "trialing" ? "trialing" : "active", expiresAt: null };
}
export function storeSource(row: StoreRow): EntSource {
  return {
    kind: "store", row, provider: row.provider, plan: row.plan, status: row.status, expiresAt: row.expiresAt?.getTime() ?? null,
    scheduledPlan: row.scheduledPlan, scheduledAt: row.scheduledAt?.getTime() ?? null,
  };
}

export interface Entitlement {
  plan: PlanId;
  complimentary: boolean;
  /** The user's entitled website (Stripe) subscription, whether or not it is the source that won. */
  subscription: SubscriptionRow | null;
  /** The source that grants `plan` (null: Free or complimentary). */
  source: EntSource | null;
  /** Every source entitled right now (website + stores). */
  sources: EntSource[];
  /** The QA comp that grants `plan` (complimentary until its expiresAt), if one does. */
  comp?: SourceRow;
}

/**
 * The QA comp entitled at `now` with the highest plan. Written with status "canceled" (never renews), so sourceEntitles
 * ends it exactly at expires_at, with no store renewal leeway.
 */
function entitledComp(rows: SourceRow[], now: number): SourceRow | null {
  let best: SourceRow | null = null;
  for (const r of rows) {
    if (r.provider !== QA_COMP_PROVIDER || !sourceEntitles({ status: r.status, expiresAt: r.expiresAt?.getTime() ?? null }, now)) continue;
    if (!best || PLAN_RANK[r.plan] > PLAN_RANK[best.plan]) best = r;
  }
  return best;
}

/**
 * The ONE place the plan is decided: the highest entitled source (website or store); a QA comp with a higher plan
 * (services/qa-comp.ts) makes it that plan, complimentary; else Hermes team accounts (role admin) get Pro without a
 * subscription ("complimentary"); else Free.
 */
export async function entitlement(db: Pick<Db, "select">, userId: string, now = Date.now()): Promise<Entitlement> {
  if (selfHosted) return { plan: "pro", complimentary: true, subscription: null, source: null, sources: [] };
  const [sub, rows] = await Promise.all([
    entitledSubscription(db, userId),
    db.select().from(subscriptionSources).where(eq(subscriptionSources.userId, userId)),
  ]);
  const all = [...(sub ? [stripeSource(sub)] : []), ...rows.filter(isStoreRow).map(storeSource)];
  const sources = all.filter((s) => sourceEntitles(s, now));
  const { plan, source } = effectivePlanOf(sources, now);
  const comp = entitledComp(rows, now);
  if (source && (!comp || PLAN_RANK[plan] >= PLAN_RANK[comp.plan])) return { plan, complimentary: false, subscription: sub, source, sources };
  if (comp) return { plan: comp.plan, complimentary: true, subscription: sub, source: null, sources, comp };
  const [u] = await db.select({ role: users.role }).from(users).where(eq(users.id, userId));
  if (u?.role === "admin") return { plan: "pro", complimentary: true, subscription: null, source: null, sources: [] };
  return { plan: "free", complimentary: false, subscription: null, source: null, sources: [] };
}

export async function effectivePlan(db: Pick<Db, "select">, userId: string, now = Date.now()): Promise<PlanId> {
  return (await entitlement(db, userId, now)).plan;
}

/**
 * Batched equivalent of `effectivePlan()` for N users in at most 3 SQL queries total (BE-12),
 * eliminating N+1 queries under Orchestrator's capacity lock (`capLock`).
 */
export async function effectivePlans(db: Pick<Db, "select">, userIds: readonly string[], now = Date.now()): Promise<Map<string, PlanId>> {
  const unique = [...new Set(userIds)];
  const out = new Map<string, PlanId>();
  if (!unique.length) return out;
  if (selfHosted) return new Map(unique.map((id) => [id, "pro"]));

  const [subRows, srcRows] = await Promise.all([
    db.select().from(subscriptions)
      .where(and(inArray(subscriptions.userId, unique), inArray(subscriptions.status, [...ENTITLED_STATUSES])))
      .orderBy(desc(subscriptions.createdAt)),
    db.select().from(subscriptionSources)
      .where(inArray(subscriptionSources.userId, unique)),
  ]);

  const bestSubByUser = new Map<string, SubscriptionRow>();
  for (const r of subRows) {
    if (!bestSubByUser.has(r.userId)) bestSubByUser.set(r.userId, r);
  }
  const srcByUser = new Map<string, SourceRow[]>();
  for (const r of srcRows) {
    let list = srcByUser.get(r.userId);
    if (!list) { list = []; srcByUser.set(r.userId, list); }
    list.push(r);
  }

  const checkAdmin: string[] = [];
  for (const uid of unique) {
    const sub = bestSubByUser.get(uid) ?? null;
    const rows = srcByUser.get(uid) ?? [];
    const all = [...(sub ? [stripeSource(sub)] : []), ...rows.filter(isStoreRow).map(storeSource)];
    const sources = all.filter((s) => sourceEntitles(s, now));
    const { plan, source } = effectivePlanOf(sources, now);
    const comp = entitledComp(rows, now);
    if (source && (!comp || PLAN_RANK[plan] >= PLAN_RANK[comp.plan])) {
      out.set(uid, plan);
    } else if (comp) {
      out.set(uid, comp.plan);
    } else {
      checkAdmin.push(uid);
    }
  }

  if (checkAdmin.length) {
    const uRows = await db.select({ id: users.id, role: users.role }).from(users).where(inArray(users.id, checkAdmin));
    const roleByUser = new Map(uRows.map((u) => [u.id, u.role]));
    for (const uid of checkAdmin) {
      out.set(uid, roleByUser.get(uid) === "admin" ? "pro" : "free");
    }
  }
  return out;
}

/** Self-hosted: every model, whatever the organization's plan. */
const orgModels = (plan: OrgPlanId) => (selfHosted ? planModels("pro") : orgPlanModels(plan));
export function planModels(plan: PlanId) {
  return planDef(plan).models;
}

/**
 * The models a user's LiteLLM key and instance get right now. `id` is what plan_state.key_plan records: the personal
 * plan id ("free" | "plus" | "pro"), or `org:<plan>` while the user holds a paid seat in an org (an active membership
 * with a seat-using role; AI teammates count). Org plans replace the personal plan's models (a Team member can't use
 * Opus even with personal Pro); free viewer seats and anyone who leaves the org get their personal plan's models.
 */
export interface ModelGrant { id: string; orgId: string | null; models: { default: string; allowed: readonly string[] } }

export const orgGrantId = (plan: OrgPlanId) => `org:${plan}`;

/** Org subscription states that count as paid (org-billing.ts LIVE). */
const ORG_LIVE_STATUSES = ["active", "trialing", "past_due"];
/** An org entitles its members only once a seat subscription is live; Enterprise and schools are provisioned by sales. */
export const orgIsPaid = (o: { plan: string; kind: string }, billingStatus: string | null | undefined) =>
  selfHosted || o.plan === "enterprise" || o.kind === "school" || ORG_LIVE_STATUSES.includes(billingStatus ?? "");

export async function orgPaid(db: Db, org: { id: string; plan: string; kind: string }): Promise<boolean> {
  const [b] = await db.select({ status: orgBilling.status }).from(orgBilling).where(eq(orgBilling.orgId, org.id));
  return orgIsPaid(org, b?.status);
}

/**
 * AI access gate (owner 2026-12-02: AI closed to everyone but the owner while it runs on the owner's own API credits).
 * Set AI_ALLOWED_EMAILS (comma separated, exact addresses) to turn it on; unset = everyone keeps their plan's models.
 * Allowed: the listed addresses (owner: chat on Claude Sonnet 5.5), and @example.com test accounts that hold a live
 * complimentary QA plan (granted only by the admin ops CLI `comp-test-plan`, qa-comp.ts; chat on Claude Haiku 5.5). A
 * domain alone is never enough: a password sign-up doesn't prove its address. Everyone else gets AI_OFF_GRANT: the
 * free plan's models on paper, but the LiteLLM key is `blocked` (litellm.ts keyEntitlements), so every model call
 * (chat, helpers, automations, images, embeddings) is refused at the proxy. Self-hosted servers are never gated.
 */
export const AI_OFF_GRANT = "ai-off";
export const OWNER_CHAT_MODEL = "claude-sonnet-5-5";
export const TEST_CHAT_MODEL = "claude-haiku-5-5";
const GRANT_SUFFIX = { sonnet: "+sonnet", haiku: "+haiku" } as const;
const AI_TEST_DOMAIN = "@example.com"; // account-deletion.ts TEST_ACCOUNT_DOMAIN (not imported: import cycle)

export function aiAllowedEmails(): string[] | null {
  if (selfHosted) return null;
  const raw = process.env.AI_ALLOWED_EMAILS?.trim();
  if (!raw) return null;
  return raw.split(",").map((e) => e.trim().toLowerCase()).filter(Boolean);
}

/** The plan grant id under a gate grant ("pro+sonnet" → "pro", "org:team+haiku" → "org:team"); AI_OFF_GRANT → "free". */
export function baseGrantId(id: string): string {
  if (id === AI_OFF_GRANT) return "free";
  for (const s of Object.values(GRANT_SUFFIX)) if (id.endsWith(s)) return id.slice(0, -s.length);
  return id;
}

/** Grant ids the gate writes: never equal to plan_state.plan, so the reconcile sweep must not treat them as pending. */
export const isGateGrantId = (id: string | null | undefined) => !!id && (id === AI_OFF_GRANT || Object.values(GRANT_SUFFIX).some((s) => id.endsWith(s)));

function withChatModel(models: ModelGrant["models"], chat: string, extra: string[] = []): ModelGrant["models"] {
  return { default: chat, allowed: [...new Set([chat, ...extra, ...models.allowed])] };
}

async function aiGate(db: Pick<Db, "select">, userId: string, g: ModelGrant, now: number): Promise<ModelGrant> {
  const allowed = aiAllowedEmails();
  if (!allowed) return g;
  const [u] = await db.select({ email: users.email, kind: users.kind }).from(users).where(eq(users.id, userId));
  const email = u?.email?.trim().toLowerCase() ?? "";
  if (email && allowed.includes(email)) return { ...g, id: g.id + GRANT_SUFFIX.sonnet, models: withChatModel(g.models, OWNER_CHAT_MODEL, [TEST_CHAT_MODEL]) };
  if (u?.kind === "person" && email.endsWith(AI_TEST_DOMAIN)) {
    const rows = await db.select().from(subscriptionSources).where(and(eq(subscriptionSources.userId, userId), eq(subscriptionSources.provider, QA_COMP_PROVIDER)));
    if (entitledComp(rows, now)) return { ...g, id: g.id + GRANT_SUFFIX.haiku, models: withChatModel(g.models, TEST_CHAT_MODEL) };
  }
  return { id: AI_OFF_GRANT, orgId: null, models: planModels("free") };
}

export async function modelGrant(db: Pick<Db, "select">, userId: string, now = Date.now()): Promise<ModelGrant> {
  const g = await aiGate(db, userId, await modelGrantOfPlan(db, userId, now), now);
  if (g.id === AI_OFF_GRANT) return g;
  // Bake-off / eval knob (local stack only, never set in prod): the chat model of every instance, whatever the plan's default.
  const extra = Object.values(devExtraTiers());
  if (extra.length) return { ...g, models: { ...g.models, allowed: [...new Set([...g.models.allowed, ...extra])] } };
  const force = process.env.VIXI_DEV_FORCE_MODEL?.trim();
  if (force && process.env.NODE_ENV !== "production" && /^[a-z0-9][a-z0-9.\-]{1,63}$/.test(force)) {
    return { ...g, models: { default: force, allowed: g.models.allowed.includes(force) ? g.models.allowed : [...g.models.allowed, force] } };
  }
  return g;
}

async function modelGrantOfPlan(db: Pick<Db, "select">, userId: string, now = Date.now()): Promise<ModelGrant> {
  const [m] = await db.select({ orgId: orgs.id, plan: orgs.plan, kind: orgs.kind, billing: orgBilling.status, role: memberships.role }).from(memberships)
    .innerJoin(orgs, eq(orgs.id, memberships.orgId))
    .leftJoin(orgBilling, eq(orgBilling.orgId, orgs.id))
    .where(and(eq(memberships.userId, userId), eq(memberships.status, "active"), isNull(orgs.deletedAt))).limit(1);
  if (m && usesSeat(m.role as Role) && orgIsPaid(m, m.billing)) return { id: orgGrantId(m.plan), orgId: m.orgId, models: orgModels(m.plan) };
  const plan = await effectivePlan(db, userId, now);
  return { id: plan, orgId: null, models: planModels(plan) };
}

/** The models of a recorded grant id (plan_state.key_plan: "free" | "plus" | "pro" | "org:<plan>"); null when unknown. */
export function grantModels(id: string | null): ModelGrant["models"] | null {
  if (!id) return null;
  if (id === AI_OFF_GRANT) return planModels("free");
  if (id.endsWith(GRANT_SUFFIX.sonnet) || id.endsWith(GRANT_SUFFIX.haiku)) {
    const base = grantModels(baseGrantId(id));
    if (!base) return null;
    return id.endsWith(GRANT_SUFFIX.sonnet) ? withChatModel(base, OWNER_CHAT_MODEL, [TEST_CHAT_MODEL]) : withChatModel(base, TEST_CHAT_MODEL);
  }
  if (id.startsWith("org:")) {
    const p = id.slice(4);
    return (ORG_PLAN_IDS as readonly string[]).includes(p) ? orgModels(p as OrgPlanId) : null;
  }
  return (PLAN_IDS as readonly string[]).includes(id) ? planModels(id as PlanId) : null;
}

/** The upgrade message when the user's plan lacks the feature, else null (the single place that decides). */
export async function featureGate(db: Db, userId: string, f: GatedFeature, now = Date.now()): Promise<string | null> {
  const plan = await effectivePlan(db, userId, now);
  return hasFeature(plan, f) ? null : upgradeMessage(f);
}

/** 403 upgrade_required with the friendly message, unless the plan includes the feature. */
export async function requireFeature(db: Db, userId: string, f: GatedFeature, now = Date.now()) {
  const message = await featureGate(db, userId, f, now);
  if (message) throw new HttpError(403, "upgrade_required", message);
  return effectivePlan(db, userId, now);
}

/** Bake-off knob (local stack only): VIXI_DEV_EXTRA_TIERS="b0=gemini-3.8-flash,b1=gemini-4-neon" adds named model options to every
 *  instance, so one stack can run several models side by side (a chat locks to one with PUT .../model {tier}). Ignored in production. */
export function devExtraTiers(): Record<string, string> {
  if (process.env.NODE_ENV === "production") return {};
  const out: Record<string, string> = {};
  for (const p of (process.env.VIXI_DEV_EXTRA_TIERS ?? "").split(",")) {
    const [t, m] = p.split("=").map((x) => x?.trim());
    if (t && m && /^[a-z][a-z0-9_]{0,31}$/.test(t) && /^[a-z0-9][a-z0-9.\-]{1,63}$/.test(m)) out[t] = m;
  }
  return out;
}
