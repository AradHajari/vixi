// Per-user LiteLLM virtual key (W3.3) and plan entitlements on it (docs/BILLING.md): `models` = the plan's models (an
// org plan's while the user holds a paid org seat) + the image model, the plan's daily allowance as the key's budget
// (personal plans; "Plan usage limits": one allowance for the whole chat, helpers included), metadata.plan. Skipped when
// MODEL_PROXY_URL is unset.
import { IMAGE_MODELS, PLAN_IDS, PLAN_USAGE_WINDOW_DURATION, parsePlanLimits, type PlanId } from "@hermes/protocol";
import { eq, sql } from "drizzle-orm";
import type { Ctx } from "../context";
import type { Db } from "../db";
import { planState, users } from "../db/schema";
import postgres from "postgres";
import { upstream } from "../lib/errors";
import { selfHosted } from "../lib/server-identity";
import { AI_OFF_GRANT, baseGrantId, modelGrant, type ModelGrant } from "./plan";
import type { Vault } from "./vault";

export const LITELLM_SERVICE = "litellm";
type Base = Omit<Ctx, "orchestrator" | "processor" | "billing" | "edu">;
type Tx = Parameters<Parameters<Ctx["db"]["transaction"]>[0]>[0];

const proxyBase = (ctx: Base) => ctx.env.MODEL_PROXY_URL?.replace(/\/$/, "") ?? null;
const headers = (ctx: Base) => ({ "content-type": "application/json", authorization: `Bearer ${ctx.env.LITELLM_MASTER_KEY ?? ""}` });

/** A personal plan's daily allowance in USD (PLAN_DAILY_LIMITS_USD over the protocol defaults); null = none (the key gets no budget). */
export function planLimitUsd(ctx: Pick<Base, "env">, plan: PlanId): number | null {
  if (ctx.env.SELF_HOSTED) return null;
  return parsePlanLimits(ctx.env.PLAN_DAILY_LIMITS_USD)[plan];
}

/** The key budget a grant carries: the personal plan's daily allowance; null for an org grant (the org team budget). */
export function grantBudgetUsd(ctx: Pick<Base, "env">, g: ModelGrant): number | null {
  if (g.orgId) return null;
  const id = baseGrantId(g.id);
  return planLimitUsd(ctx, (PLAN_IDS as readonly string[]).includes(id) ? (id as PlanId) : "free");
}

/**
 * In-flight model calls a personal key may have at once (LiteLLM `max_parallel_requests`). LiteLLM checks `max_budget`
 * before a call and books its cost after, so every call already in flight when the allowance runs out still goes
 * through: concurrent runs (helpers, automations, several chats) overshot the daily budget. This bounds the overshoot
 * to N calls. Org grants have no per-key cap (the org team budget applies).
 *
 * N must stay above what one person's agent legitimately runs at once, or LiteLLM answers 429 to the product's own
 * fan-out: up to 10 helpers per call on every plan (model_config.py DELEGATION_COMMON max_concurrent_children), at most
 * 20 live helpers per instance (delegation_ext.py MAX_LIVE_HELPERS, paid depth 2), 3 automations at once
 * (HERMES_CRON_MAX_PARALLEL) plus chats and utility calls (titles, compression). A cap of 2-6 throttled a Free swarm of
 * 3 helpers and every paid one.
 */
export const PLAN_MAX_PARALLEL_REQUESTS: Record<PlanId, number> = { free: 16, plus: 28, pro: 32 };
export function grantMaxParallel(g: ModelGrant): number | null {
  if (g.orgId || selfHosted) return null;
  const id = baseGrantId(g.id);
  return PLAN_MAX_PARALLEL_REQUESTS[(PLAN_IDS as readonly string[]).includes(id) ? (id as PlanId) : "free"];
}

/**
 * Key settings for a model grant (services/plan.ts `modelGrant`): chat models + the image model. Personal plans: the
 * plan's daily allowance as `max_budget` over a one-day `budget_duration`, so LiteLLM refuses every model call of the
 * person (chat, helpers, automations, images) once it is used up. Org grants leave the key budget alone (the org team
 * budget caps spend; AI teammates keep their own per-key budget).
 */
export function keyEntitlements(userId: string, g: ModelGrant, budgetUsd: number | null, routes: string[] = KEY_ROUTES) {
  const metadata = { userId, plan: g.id, defaultModel: g.models.default, ...(g.orgId ? { orgId: g.orgId } : {}) };
  const budget = g.orgId ? {} : { max_budget: budgetUsd, budget_duration: budgetUsd === null ? null : PLAN_USAGE_WINDOW_DURATION };
  // AI_OFF_GRANT (plan.ts aiGate): `blocked` makes LiteLLM refuse every call on the key. Never an empty `models` list
  // instead: LiteLLM reads an empty list as "all models". Every other grant sends blocked: false, so reopening AI unblocks.
  return { models: [...g.models.allowed, ...IMAGE_MODELS, ...UTILITY_MODELS], ...budget, max_parallel_requests: grantMaxParallel(g), metadata, blocked: g.id === AI_OFF_GRANT, ...(routes.length ? { allowed_routes: routes } : {}) };
}

/**
 * Proxy aliases every key needs whatever the plan: `embed` (python/hermes_cloud hermes_plugin/embed.py, vixi-memory
 * vectors.py) serves skill finding and memory recall. Missing from the key, every embedding call got a 403 and both
 * silently fell back to keyword matching (found 2026-11-14).
 */
export const UTILITY_MODELS: readonly string[] = ["embed"];

/**
 * The routes a person's key may call (LiteLLM key `allowed_routes`; security audit 2026-11-11): model calls only. The
 * instance uses /v1/messages, /v1/chat/completions, /v1/responses, /v1/embeddings, /v1/images/generations and /v1/models,
 * all in LiteLLM's `llm_api_routes` group; a key that leaks from a container can't reach key, user, team or spend routes.
 * LITELLM_KEY_ALLOWED_ROUTES overrides the list (comma separated; empty = no restriction).
 */
export const KEY_ROUTES = ["llm_api_routes"];
export const keyRoutes = (ctx: Pick<Base, "env">) => (ctx.env.LITELLM_KEY_ALLOWED_ROUTES ?? KEY_ROUTES.join(",")).split(",").map((r) => r.trim()).filter(Boolean);

/**
 * Who a key's spend is for, as the LiteLLM `key_alias` (`<class>:<userId>`, unique per key): `test` for our own evals, QA,
 * smoke and bench accounts (example.com / hermes.test / qa-*, eval-*, ... addresses), `agent` for AI teammates and system
 * agents, `user` for everyone else. Spend logs keep the alias (metadata.user_api_key_alias) after the account is deleted
 * and its email anonymised, so cost reports can split test traffic from real use (perf/cost 2026-11-15).
 */
const TEST_EMAIL = /@(example\.(com|org|net)|hermes\.test|test\.invalid)$|^(qa|eval|evals|bench|e2e|smoke|test|keylag|skmem|mem)[-+._]|\+(qa|eval|test|vixiqa)/i;
export function accountClass(email: string | null | undefined, kind?: string | null): "test" | "agent" | "user" {
  if (kind && kind !== "person") return "agent";
  return email && TEST_EMAIL.test(email) ? "test" : "user";
}
async function keyAlias(db: Pick<Db, "select">, userId: string): Promise<string> {
  try {
    const [u] = await db.select({ email: users.email, kind: users.kind }).from(users).where(eq(users.id, userId));
    return `${accountClass(u?.email, u?.kind)}:${userId}`;
  } catch { return `user:${userId}`; }
}

/**
 * Every write to a user's model key, and to plan_state.key_plan (what the key has; the instance follows it,
 * routes/internal.ts settings), runs under this per-user lock: a Postgres advisory lock held for one transaction. Each
 * writer reads the grant, writes the LiteLLM key and records key_plan in one step, so a key creation and a plan change
 * can't interleave. Before (2026-11-19, the first turn after a Pro upgrade got 403 key_model_access_denied in 2 of ~8
 * local runs): provisioning read the Free grant and started generating the key; the upgrade's key update found no key
 * yet, did nothing and recorded key_plan "pro"; the key was then stored with Free's models. The instance followed
 * key_plan to Sonnet and every turn was refused until the next plan change. All database work inside goes through `tx`
 * (and a vault over it), so the holder never needs a second pool connection while waiters hold theirs.
 */
async function withKeyLock<T>(ctx: Base, userId: string, fn: (tx: Tx, vault: Vault) => Promise<T>): Promise<T> {
  return ctx.db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${userId}, 7324))`);
    return fn(tx, ctx.vault.over(tx));
  });
}

/**
 * The user's LiteLLM key; generated on first use with the model grant of that moment, read under the key lock (a plan
 * change either commits first and is read here, or waits and then updates this key), and recorded as
 * plan_state.key_plan when the row exists. Null when no proxy is configured.
 */
export async function ensureModelKey(ctx: Base, userId: string): Promise<string | null> {
  const existing = await ctx.vault.findSystem(userId, LITELLM_SERVICE);
  if (existing?.values.key) return existing.values.key;
  const base = proxyBase(ctx);
  if (!base) return null;
  return withKeyLock(ctx, userId, async (tx, vault) => {
    const made = await vault.findSystem(userId, LITELLM_SERVICE);
    if (made?.values.key) return made.values.key; // another caller generated it while this one waited
    const grant = await modelGrant(tx, userId, ctx.clock.now());
    const res = await ctx.fetch(`${base}/key/generate`, {
      method: "POST", headers: headers(ctx),
      body: JSON.stringify({ ...keyEntitlements(userId, grant, grantBudgetUsd(ctx, grant), keyRoutes(ctx)), user_id: userId, key_alias: await keyAlias(tx, userId) }),
    });
    if (!res.ok) throw upstream(`LiteLLM key/generate returned ${res.status}`);
    const body = (await res.json()) as { key?: string };
    if (!body.key) throw upstream("LiteLLM key/generate returned no key");
    await vault.put(userId, { service: LITELLM_SERVICE, name: "virtual-key", kind: "system", values: { key: body.key } });
    await tx.update(planState).set({ keyPlan: grant.id, updatedAt: new Date(ctx.clock.now()) }).where(eq(planState.userId, userId));
    return body.key;
  });
}

/** The grant a key carries on the proxy (`GET /key/info` metadata.plan, max_budget, budget_duration); null when unknown. */
async function keyCarries(ctx: Base, base: string, key: string): Promise<{ plan: string | null; maxBudget: number | null; duration: string | null } | null> {
  const r = await ctx.fetch(`${base}/key/info?key=${encodeURIComponent(key)}`, { method: "GET", headers: headers(ctx) }).catch(() => null);
  if (!r?.ok) return null;
  const i = ((await r.json().catch(() => null)) as { info?: { max_budget?: number | null; budget_duration?: string | null; metadata?: { plan?: unknown } } } | null)?.info;
  if (!i) return null;
  return { plan: typeof i.metadata?.plan === "string" ? i.metadata.plan : null, maxBudget: typeof i.max_budget === "number" ? i.max_budget : null, duration: i.budget_duration ?? null };
}

/**
 * Applies a model grant to the user's existing key (under the key lock). True when the key now matches it, or there is
 * nothing to update: no proxy, or no key yet (ensureModelKey generates it, under the same lock, with the grant of that
 * moment). A personal grant starts a fresh allowance window (`spend: 0`): a key's spend is otherwise its lifetime total,
 * which would be over any daily budget the moment the budget is set. It runs only when the grant changes
 * (plan_state.key_plan), so a plan change starts a fresh day; when key_plan is unknown and the key already carries this
 * grant, its spend is kept (no free second allowance).
 */
async function updateModelKey(ctx: Base, tx: Tx, vault: Vault, userId: string, grant: ModelGrant, recorded: string | null): Promise<boolean> {
  const base = proxyBase(ctx);
  if (!base) return true;
  const key = (await vault.findSystem(userId, LITELLM_SERVICE))?.values.key;
  if (!key) return true;
  const budget = grantBudgetUsd(ctx, grant);
  // key_plan unknown (null: no plan_state row when the key was generated, or a failed update) → ask LiteLLM what the key
  // already carries. A key that already has this grant keeps its spend: before (S7, 2026-11-19), a new account's key was
  // generated before its plan_state row existed, so key_plan was never recorded and the first apply (reconcile, or the
  // instance's settings read) set spend back to 0 mid-day, handing a fresh Free account a second allowance.
  const carried = !grant.orgId && recorded === null ? await keyCarries(ctx, base, key) : null;
  const keep = !!grant.orgId || (carried?.plan === grant.id && carried.maxBudget === budget && carried.duration === PLAN_USAGE_WINDOW_DURATION);
  const fresh = keep ? {} : { spend: 0 };
  const res = await ctx.fetch(`${base}/key/update`, {
    method: "POST", headers: headers(ctx), body: JSON.stringify({ key, ...keyEntitlements(userId, grant, budget, keyRoutes(ctx)), ...fresh, key_alias: await keyAlias(tx, userId) }),
  });
  if (!res.ok) {
    ctx.log.warn({ userId, status: res.status }, "LiteLLM key/update failed");
    return false;
  }
  return true;
}

/**
 * Brings the user's key to their current model grant (billing.ts applyEntitlements), under the key lock: reads
 * plan_state.key_plan and the grant, updates the key when they differ and records the grant (null after a failed update,
 * so the reconcile job retries it; org grants never equal plan_state.plan). Returns what key_plan now says.
 */
export async function syncModelKey(ctx: Base, userId: string): Promise<string | null> {
  return withKeyLock(ctx, userId, async (tx, vault) => {
    const [ps] = await tx.select({ keyPlan: planState.keyPlan }).from(planState).where(eq(planState.userId, userId));
    const grant = await modelGrant(tx, userId, ctx.clock.now());
    if (ps?.keyPlan === grant.id) return grant.id;
    const ok = await updateModelKey(ctx, tx, vault, userId, grant, ps?.keyPlan ?? null).catch((err) => { ctx.log.warn({ err: String(err), userId }, "model key update failed"); return false; });
    const keyPlan = ok ? grant.id : null;
    await tx.update(planState).set({ keyPlan, updatedAt: new Date(ctx.clock.now()) }).where(eq(planState.userId, userId));
    return keyPlan;
  });
}

/** One spend-log row as LiteLLM returns it (`GET /spend/logs?summarize=false`); only the fields we use. */
export interface SpendLogRow {
  request_id?: string; startTime?: string; model?: string; model_group?: string; user?: string | null;
  api_key?: string; spend?: number; prompt_tokens?: number; completion_tokens?: number; total_tokens?: number;
  /** "success" | "failure" (a refused request, e.g. a model the key doesn't allow, is logged with 0 tokens). */
  status?: string;
  metadata?: { usage_object?: Record<string, unknown> | null; user_api_key_user_id?: string | null } & Record<string, unknown>;
}

const day = (d: Date) => d.toISOString().slice(0, 10);

/**
 * Spend logs between two instants (inclusive dates, UTC), optionally for one user. LiteLLM filters by day; callers
 * filter rows by exact time if needed.
 */
export async function spendLogs(ctx: Base, from: Date, to: Date, userId?: string): Promise<SpendLogRow[]> {
  if (ctx.env.LITELLM_DATABASE_URL) return spendLogsDb(ctx.env.LITELLM_DATABASE_URL, from, to, userId);
  const base = proxyBase(ctx);
  if (!base) return [];
  const q = new URLSearchParams({ start_date: day(from), end_date: day(new Date(to.getTime() + 86_400_000)), summarize: "false" });
  if (userId) q.set("user_id", userId);
  const res = await ctx.fetch(`${base}/spend/logs?${q}`, { method: "GET", headers: headers(ctx) });
  if (!res.ok) throw upstream(`LiteLLM spend/logs returned ${res.status}`);
  const body = (await res.json()) as unknown;
  const rows = Array.isArray(body) ? body : Array.isArray((body as { data?: unknown }).data) ? (body as { data: unknown[] }).data : [];
  return (rows as SpendLogRow[]).filter((r) => r.status !== "failure" && (!userId || rowUser(r) === userId));
}

let spendDb: { url: string; sql: postgres.Sql } | null = null;
/** One small pool to LiteLLM's database; connections close when idle, so nothing is held between syncs. */
function spendSql(url: string) {
  if (spendDb?.url !== url) spendDb = { url, sql: postgres(url, { max: 2, idle_timeout: 20, connect_timeout: 10, onnotice: () => {} }) };
  return spendDb.sql;
}

/**
 * Spend logs read from LiteLLM's table: rows with from <= startTime <= to (exact, not whole days), only the fields the
 * callers use (metadata trimmed to the few keys usage/billing read), failures left out. startTime is stored as UTC.
 */
export async function spendLogsDb(url: string, from: Date, to: Date, userId?: string): Promise<SpendLogRow[]> {
  const sql = spendSql(url);
  const who = userId ? sql`and coalesce(nullif("user", ''), metadata->>'user_api_key_user_id') = ${userId}` : sql``;
  const rows = await sql<SpendLogRow[]>`
    select request_id, call_type, model, model_group, nullif("user", '') as "user", spend, prompt_tokens, completion_tokens,
      total_tokens, status, session_id, to_char("startTime", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "startTime",
      jsonb_build_object('usage_object', metadata->'usage_object', 'user_api_key_user_id', metadata->'user_api_key_user_id',
        'spend_logs_metadata', metadata->'spend_logs_metadata', 'litellm_session_id', metadata->'litellm_session_id',
        'session_id', metadata->'session_id') as metadata
    from "LiteLLM_SpendLogs"
    where "startTime" >= (${from.toISOString()}::timestamptz at time zone 'UTC')
      and "startTime" <= (${to.toISOString()}::timestamptz at time zone 'UTC')
      and coalesce(status, '') <> 'failure' ${who}
    order by "startTime"`;
  return [...rows];
}

export function rowUser(r: SpendLogRow): string | null {
  return r.user || r.metadata?.user_api_key_user_id || null;
}

/**
 * Vixi AI for Work: one LiteLLM "team" per org (team_id = org id) whose `max_budget` is the pooled credits, reset every
 * 30 days; member keys are attached to it so the budget applies to all of them. `maxBudgetUsd` null = no cap (overage
 * on). Returns false on an upstream failure (callers retry later); true when done or when no proxy is configured.
 */
export async function syncOrgTeam(ctx: Base, orgId: string, o: { alias: string; maxBudgetUsd: number | null; memberIds: string[]; dlp?: Record<string, unknown> | null }): Promise<boolean> {
  const base = proxyBase(ctx);
  if (!base) return true;
  // `tavix_dlp` turns on the model proxy DLP guardrail (services/model-proxy/tavix_dlp.py) for the org's keys.
  const team = { team_id: orgId, team_alias: o.alias, max_budget: o.maxBudgetUsd, budget_duration: o.maxBudgetUsd === null ? null : "30d", metadata: { orgId, ...(o.dlp ? { tavix_dlp: o.dlp } : {}) } };
  try {
    const info = await ctx.fetch(`${base}/team/info?team_id=${encodeURIComponent(orgId)}`, { method: "GET", headers: headers(ctx) });
    const res = await ctx.fetch(`${base}/team/${info.ok ? "update" : "new"}`, { method: "POST", headers: headers(ctx), body: JSON.stringify(team) });
    if (!res.ok) { ctx.log.warn({ orgId, status: res.status }, "LiteLLM team sync failed"); return false; }
    let ok = true;
    for (const userId of o.memberIds) {
      const key = (await ctx.vault.findSystem(userId, LITELLM_SERVICE))?.values.key;
      if (!key) continue; // generated later; attachOrgKey runs then
      // LiteLLM refuses (403) to move a key into a team its user isn't a member of: add the member first.
      if (!(await addTeamMember(ctx, base, orgId, userId))) { ok = false; continue; }
      const r = await ctx.fetch(`${base}/key/update`, { method: "POST", headers: headers(ctx), body: JSON.stringify({ key, team_id: orgId }) });
      if (!r.ok) { ctx.log.warn({ orgId, userId, status: r.status }, "LiteLLM key team attach failed"); ok = false; }
    }
    return ok;
  } catch (err) {
    ctx.log.warn({ orgId, err: String(err) }, "LiteLLM team sync failed");
    return false;
  }
}

/** Adds a user to an org team (idempotent: "already a member" counts as done). */
async function addTeamMember(ctx: Base, base: string, orgId: string, userId: string): Promise<boolean> {
  const r = await ctx.fetch(`${base}/team/member_add`, { method: "POST", headers: headers(ctx), body: JSON.stringify({ team_id: orgId, member: [{ user_id: userId, role: "user" }] }) });
  if (r.ok) return true;
  const text = await r.text().catch(() => "");
  if (/already/i.test(text)) return true;
  ctx.log.warn({ orgId, userId, status: r.status }, "LiteLLM team member add failed");
  return false;
}

/** Detaches a key from its org team and drops the team membership (offboarding). No-op without a proxy or a key. */
export async function detachOrgKey(ctx: Base, userId: string, orgId?: string): Promise<boolean> {
  const base = proxyBase(ctx);
  if (!base) return true;
  const key = (await ctx.vault.findSystem(userId, LITELLM_SERVICE))?.values.key;
  if (!key) return true;
  const r = await ctx.fetch(`${base}/key/update`, { method: "POST", headers: headers(ctx), body: JSON.stringify({ key, team_id: null }) }).catch(() => null);
  if (orgId) await ctx.fetch(`${base}/team/member_delete`, { method: "POST", headers: headers(ctx), body: JSON.stringify({ team_id: orgId, user_id: userId }) }).catch(() => null);
  return !!r?.ok;
}

/**
 * Vixi AI for Work: a per-key monthly budget (AI teammate budgets). `maxBudgetUsd` null removes it. Returns false on an
 * upstream failure; true when applied or when no proxy/key exists yet.
 */
export async function setKeyBudget(ctx: Base, userId: string, maxBudgetUsd: number | null): Promise<boolean> {
  const base = proxyBase(ctx);
  if (!base) return true;
  const key = (await ctx.vault.findSystem(userId, LITELLM_SERVICE))?.values.key;
  if (!key) return true;
  const r = await ctx.fetch(`${base}/key/update`, {
    method: "POST", headers: headers(ctx),
    body: JSON.stringify({ key, max_budget: maxBudgetUsd, budget_duration: maxBudgetUsd === null ? null : "30d" }),
  }).catch(() => null);
  return !!r?.ok;
}

/** A key's budget window (`GET /key/info`): spend in the current window, the cap and when the window resets. */
export interface KeyBudget { spend: number; maxBudget: number | null; resetsAt: string | null }

/** The key's current budget window; null when unknown (no proxy, no key, error). */
export async function keyBudget(ctx: Base, userId: string): Promise<KeyBudget | null> {
  const base = proxyBase(ctx);
  if (!base) return null;
  const key = (await ctx.vault.findSystem(userId, LITELLM_SERVICE))?.values.key;
  if (!key) return null;
  const r = await ctx.fetch(`${base}/key/info?key=${encodeURIComponent(key)}`, { method: "GET", headers: headers(ctx) }).catch(() => null);
  if (!r?.ok) return null;
  const body = (await r.json().catch(() => null)) as { info?: { spend?: number; max_budget?: number | null; budget_reset_at?: string | null } } | null;
  const i = body?.info;
  if (typeof i?.spend !== "number") return null;
  const at = typeof i.budget_reset_at === "string" ? Date.parse(i.budget_reset_at.endsWith("Z") || /[+-]\d\d:?\d\d$/.test(i.budget_reset_at) ? i.budget_reset_at : `${i.budget_reset_at}Z`) : NaN;
  return { spend: i.spend, maxBudget: typeof i.max_budget === "number" ? i.max_budget : null, resetsAt: Number.isNaN(at) ? null : new Date(at).toISOString() };
}

/** Current-period spend (USD) on a user's key from `GET /key/info`; null when unknown (no proxy, no key, error). */
export async function keySpendUsd(ctx: Base, userId: string): Promise<number | null> {
  return (await keyBudget(ctx, userId))?.spend ?? null;
}
