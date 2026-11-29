// Audit + version history for store changes (docs/SHOPIFY.md "versions.ts").
// runMutation: inspect -> classify -> approval -> change row (pending, seq) -> capture BEFORE with the field's recipe -> execute -> capture AFTER -> record.
// restoreChanges: runs the recorded inverses newest first, conflict-checks the current state against the recorded AFTER, records `restoreOf` rows.
// Mutations are never retried: a transport failure after sending is `ambiguous`.
import { createHash } from "node:crypto";
import type { ShopifyApprovalOutcome, ShopifyChange, ShopifyChangeEntry, ShopifyChangeStatus } from "@hermes/protocol";
import { and, desc, eq, lt, sql } from "drizzle-orm";
import type { Ctx } from "../../context";
import { shopifyChanges, shopifyStores } from "../../db/schema";
import { writeAudit } from "../audit";
import { requestApproval } from "./approvals";
import { errorCode, ShopifyError } from "./errors";
import { inspectOperation, topLevelCalls } from "./operation";
import { classifyMutation } from "./risk";
import { RECIPES, recipeFor, type StoredEntry } from "./recipes";
import { executeGraphql, limitsFor } from "./transport";
import type { ClientIdentity, MutationClassification, NormalizedResult, ShopBinding, TopLevelCall } from "./types";
import { markNeedsAttention } from "./stores";

export { RECIPES };

type ChangeRow = typeof shopifyChanges.$inferSelect;

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const MAX_TARGETS_PER_CALL = 25;

// ---------------------------------------------------------------------------------------------------------------- public shape
export function toChange(r: ChangeRow): ShopifyChange {
  const entries = (Array.isArray(r.entries) ? (r.entries as StoredEntry[]) : []).map<ShopifyChangeEntry>((e) => ({
    resource: e.resource, type: e.type, label: e.label, operation: e.operation, restorable: e.restorable, note: e.note ?? null,
  }));
  return {
    id: r.id, storeId: r.storeId, shop: r.shop, seq: r.seq, client: { kind: r.clientKind, label: r.clientLabel },
    title: r.title, reason: r.reason, risk: r.risk, operationName: r.operationName, fields: r.fields, status: r.status, approval: r.approval,
    userErrors: (Array.isArray(r.userErrors) ? r.userErrors : []) as ShopifyChange["userErrors"], entries, restoreOf: r.restoreOf,
    createdAt: r.createdAt.toISOString(), finishedAt: r.finishedAt?.toISOString() ?? null,
  };
}

const actorOf = (client: ClientIdentity, actor?: string) => actor ?? (client.kind === "user" ? "user" : client.kind);

// ---------------------------------------------------------------------------------------------------------------- rows
async function insertChange(ctx: Ctx, v: Omit<typeof shopifyChanges.$inferInsert, "seq" | "id">): Promise<ChangeRow> {
  return ctx.db.transaction(async (tx) => {
    // Serialise seq allocation per store; the unique (store_id, seq) index is the backstop.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"shopify-seq:" + v.storeId}))`);
    const [m] = await tx.select({ n: sql<number>`coalesce(max(${shopifyChanges.seq}), 0)` }).from(shopifyChanges).where(eq(shopifyChanges.storeId, v.storeId));
    const [row] = await tx.insert(shopifyChanges).values({ ...v, seq: Number(m?.n ?? 0) + 1 }).returning();
    return row!;
  });
}

async function finishChange(ctx: Ctx, id: string, patch: Partial<typeof shopifyChanges.$inferInsert>): Promise<ChangeRow> {
  const [row] = await ctx.db.update(shopifyChanges).set({ finishedAt: new Date(ctx.clock.now()), ...patch }).where(eq(shopifyChanges.id, id)).returning();
  return row!;
}

async function announceChange(ctx: Ctx, row: ChangeRow, action: string, client: ClientIdentity, actor?: string, extra: Record<string, unknown> = {}) {
  await writeAudit(ctx.db, {
    userId: row.userId, actor: actorOf(client, actor), action, target: row.shop,
    meta: {
      client: { kind: client.kind, label: client.label }, changeId: row.id, seq: row.seq, risk: row.risk, fields: row.fields, reason: row.reason,
      status: row.status, approval: row.approval, requestId: row.requestId, ...(row.restoreOf ? { restoreOf: row.restoreOf } : {}), ...extra,
    },
  });
  await ctx.events.event(row.userId, "shopify_change", toChange(row));
}

// ---------------------------------------------------------------------------------------------------------------- state capture
const getPath = (data: unknown, path: string): unknown => {
  let v: unknown = data;
  for (const k of path.split(".")) v = v && typeof v === "object" ? (v as Record<string, unknown>)[k] : undefined;
  return v === undefined ? null : v;
};

/** Stable JSON (sorted keys) so two reads of the same state compare equal. */
export function canonical(v: unknown): string {
  const norm = (x: unknown): unknown => Array.isArray(x) ? x.map(norm)
    : x && typeof x === "object" ? Object.fromEntries(Object.keys(x as object).sort().map((k) => [k, norm((x as Record<string, unknown>)[k])])) : x;
  return JSON.stringify(norm(v) ?? null);
}

async function readState(ctx: Ctx, b: ShopBinding, field: string, target: string): Promise<{ ok: boolean; value: unknown }> {
  const recipe = recipeFor(field);
  if (!recipe) return { ok: false, value: null };
  try {
    const q = recipe.read(target);
    const r = await executeGraphql(ctx, b, q.query, q.variables, { retryReads: true });
    if (r.errors.length || !r.data) return { ok: false, value: null };
    return { ok: true, value: getPath(r.data, q.path) };
  } catch (e) {
    if (errorCode(e) === "UNAUTHORIZED") throw e;
    return { ok: false, value: null };
  }
}

const GID_RE = /^gid:\/\/shopify\/([A-Za-z]+)\/[^\s"]+$/;
/** Every gid of `type` found anywhere in `data` (the ids a create call returned). */
function gidsOfType(data: unknown, type: string): string[] {
  const out = new Set<string>();
  const walk = (v: unknown) => {
    if (typeof v === "string") { const m = GID_RE.exec(v); if (m && m[1] === type) out.add(v); }
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") Object.values(v).forEach(walk);
  };
  walk(data);
  return [...out];
}

interface Captured { call: TopLevelCall; field: string; target: string; before: { ok: boolean; value: unknown } }

/** Runs the mutation with before/after snapshots. Throws transport errors untouched. */
async function executeCaptured(ctx: Ctx, b: ShopBinding, document: string, variables: Record<string, unknown>, operationName: string | null): Promise<{
  result: NormalizedResult; entries: StoredEntry[]; fields: string[]; unrecorded: string[];
}> {
  const insp = inspectOperation(document, variables, operationName, limitsFor(b));
  const calls = topLevelCalls(insp.ast, insp.operation, variables);
  const fields = [...new Set(calls.map((c) => c.field))];
  const unrecorded = fields.filter((f) => !recipeFor(f));

  const captured: Captured[] = [];
  for (const call of calls) {
    const recipe = recipeFor(call.field);
    if (!recipe) continue;
    let targets: string[] = [];
    try { targets = recipe.targets(call).slice(0, MAX_TARGETS_PER_CALL); } catch { targets = []; }
    for (const target of targets) captured.push({ call, field: call.field, target, before: await readState(ctx, b, call.field, target) });
  }

  const result = await executeGraphql(ctx, b, document, variables, { retryReads: false });
  if (!result.ok || !result.data) return { result, entries: [], fields, unrecorded };

  const entries: StoredEntry[] = [];
  const build = async (call: TopLevelCall, field: string, target: string, before: { ok: boolean; value: unknown }, created: boolean) => {
    const recipe = recipeFor(field)!;
    const after = await readState(ctx, b, field, target);
    const bv = created ? null : before.value;
    const known = (created || before.ok) && after.ok;
    let inverse: { document: string; variables: Record<string, unknown> } | null = null;
    let note: string | null = null;
    if (known) {
      try { inverse = recipe.inverse(target, bv, after.value); } catch { inverse = null; }
      if (!inverse) note = recipe.operation === "delete" ? "Recorded; deleted records cannot be recreated with the same id." : canonical(bv) === canonical(after.value) ? "No net change." : "Recorded; this kind of change cannot be restored automatically.";
    } else note = "Could not read the state of this record (missing permission or API error), so it cannot be restored automatically.";
    entries.push({
      resource: target.split("|")[0]!, type: recipe.type, label: safeLabel(recipe, target, bv, after.value), operation: recipe.operation,
      restorable: !!inverse, note, field, target, before: bv, after: after.value, inverse,
    });
  };
  for (const c of captured) await build(c.call, c.field, c.target, c.before, false);
  // Creates: the new ids only exist in the response.
  for (const call of calls) {
    const recipe = recipeFor(call.field);
    if (!recipe || recipe.operation !== "create") continue;
    const ids = gidsOfType((result.data as Record<string, unknown>)[call.alias], recipe.type).slice(0, MAX_TARGETS_PER_CALL);
    for (const id of ids) await build(call, call.field, id, { ok: true, value: null }, true);
  }
  return { result, entries, fields, unrecorded };
}

function safeLabel(recipe: { label: (g: string, b: unknown, a: unknown) => string }, target: string, before: unknown, after: unknown): string {
  try { return recipe.label(target, before, after).slice(0, 200); } catch { return target; }
}

// ---------------------------------------------------------------------------------------------------------------- runMutation
export interface RunMutationArgs { document: string; variables?: Record<string, unknown> | null; operationName?: string | null; reason: string; actor?: string }
export interface VersionInfo { seq: number; changeId: string; recorded: boolean; restorable: boolean; note: string }
export interface RunMutationOutcome { result: NormalizedResult; change: ShopifyChange; version: VersionInfo }

function versionInfo(row: ChangeRow, entries: StoredEntry[], unrecorded: string[]): VersionInfo {
  const restorable = entries.some((e) => e.restorable);
  const note = !entries.length
    ? (unrecorded.length ? `Recorded in History (change #${row.seq}), but ${unrecorded.join(", ")} has no snapshot recipe, so it cannot be restored automatically.` : `Recorded in History (change #${row.seq}).`)
    : restorable ? `Recorded as change #${row.seq}. Restore it with version_restore(change=${row.seq}).`
      : `Recorded as change #${row.seq}, but it cannot be restored automatically.`;
  return { seq: row.seq, changeId: row.id, recorded: true, restorable, note: unrecorded.length && entries.length ? `${note} Not snapshotted: ${unrecorded.join(", ")}.` : note };
}

export async function runMutation(ctx: Ctx, b: ShopBinding, client: ClientIdentity, args: RunMutationArgs): Promise<RunMutationOutcome> {
  const variables = args.variables ?? {};
  const insp = inspectOperation(args.document, variables, args.operationName, limitsFor(b));
  if (insp.operationType !== "mutation") throw new ShopifyError("NOT_A_MUTATION", "This document is a query. Use shopify_graphql_query for reads.");
  const calls = topLevelCalls(insp.ast, insp.operation, variables);
  const cls: MutationClassification = classifyMutation(calls, { approvalMode: b.approvalMode, confirmHighRisk: b.confirmHighRisk }, client);
  const base = {
    userId: b.userId, storeId: b.storeId, shop: b.shop, clientKind: client.kind, clientLabel: client.label, agentConnectionId: client.agentConnectionId ?? null,
    title: cls.title, reason: args.reason, risk: cls.risk, operationName: insp.operationName, fields: cls.fields,
    docSha256: sha(args.document), varsSha256: sha(JSON.stringify(variables)),
  };

  let approval: ShopifyApprovalOutcome = "not_required";
  let approvalId: string | null = null;
  if (cls.requiresApproval) {
    const a = await requestApproval(ctx, b, client, cls, args.reason);
    approvalId = a.approvalId;
    if (a.outcome !== "approved") {
      const denied = a.outcome === "denied";
      const row = await insertChange(ctx, { ...base, status: denied ? "denied" : "rejected", approval: a.outcome, approvalId, finishedAt: new Date(ctx.clock.now()) });
      await announceChange(ctx, row, "shopify.mutation", client, args.actor);
      const code = denied ? "APPROVAL_DENIED" : a.outcome === "timeout" ? "APPROVAL_TIMEOUT" : "APPROVAL_UNAVAILABLE";
      const msg = denied ? "The store owner denied this change. Nothing was changed. Do not retry it; ask what they would like instead."
        : a.outcome === "timeout" ? "The store owner did not respond in time. Nothing was changed. Ask them to approve and try again."
          : "The approval could not be completed (the store was disconnected or approvals are unavailable). Nothing was changed.";
      throw new ShopifyError(code, msg, { changeId: row.id, seq: row.seq });
    }
    approval = "approved";
  }

  const row = await insertChange(ctx, { ...base, status: "pending", approval, approvalId });
  let ran: Awaited<ReturnType<typeof executeCaptured>>;
  try {
    ran = await executeCaptured(ctx, b, args.document, variables, insp.operationName);
  } catch (e) {
    const code = errorCode(e);
    const ambiguous = code === "TRANSPORT_AMBIGUITY";
    if (code === "UNAUTHORIZED") await markNeedsAttention(ctx, b.storeId).catch(() => {});
    const done = await finishChange(ctx, row.id, {
      status: ambiguous ? "ambiguous" : "rejected", userErrors: [{ message: e instanceof Error ? e.message.slice(0, 500) : "failed" }],
    });
    await announceChange(ctx, done, "shopify.mutation", client, args.actor, { error: code ?? "error" });
    if (e instanceof ShopifyError) throw e;
    throw Object.assign(e instanceof Error ? e : new Error(String(e)), { changeId: row.id, seq: row.seq });
  }

  const { result, entries, unrecorded } = ran;
  const done = await finishChange(ctx, row.id, {
    status: result.ok ? "completed" : "rejected", requestId: result.request_id, entries,
    userErrors: result.user_errors.map((u) => ({ field: u.field ?? null, message: u.message })).concat(result.errors.map((e) => ({ field: null, message: e.message }))).slice(0, 20),
  });
  await announceChange(ctx, done, "shopify.mutation", client, args.actor);
  return { result, change: toChange(done), version: versionInfo(done, entries, result.ok ? unrecorded : []) };
}

// ---------------------------------------------------------------------------------------------------------------- reading history
export async function listChanges(ctx: Ctx, userId: string, o: { storeId: string; limit?: number; before?: number; status?: ShopifyChangeStatus }): Promise<{ changes: ShopifyChange[]; next: number | null }> {
  const limit = Math.min(Math.max(o.limit ?? 30, 1), 100);
  const where = and(eq(shopifyChanges.userId, userId), eq(shopifyChanges.storeId, o.storeId),
    o.before ? lt(shopifyChanges.seq, o.before) : undefined, o.status ? eq(shopifyChanges.status, o.status) : undefined);
  const rows = await ctx.db.select().from(shopifyChanges).where(where).orderBy(desc(shopifyChanges.seq)).limit(limit + 1);
  const page = rows.slice(0, limit);
  return { changes: page.map(toChange), next: rows.length > limit ? page[page.length - 1]!.seq : null };
}

/** A change by uuid or by per-store seq number. */
export async function findChange(ctx: Ctx, userId: string, storeId: string, ref: string | number): Promise<ChangeRow | null> {
  const s = String(ref).trim().replace(/^#/, "");
  const cond = /^\d+$/.test(s) ? eq(shopifyChanges.seq, Number(s)) : /^[0-9a-f-]{36}$/i.test(s) ? eq(shopifyChanges.id, s) : null;
  if (!cond) return null;
  const [row] = await ctx.db.select().from(shopifyChanges).where(and(eq(shopifyChanges.userId, userId), eq(shopifyChanges.storeId, storeId), cond));
  return row ?? null;
}

/** A change by uuid across the user's stores (user API restore endpoint). */
export async function findChangeById(ctx: Ctx, userId: string, id: string): Promise<ChangeRow | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const [row] = await ctx.db.select().from(shopifyChanges).where(and(eq(shopifyChanges.userId, userId), eq(shopifyChanges.id, id)));
  return row ?? null;
}

export async function storeShop(ctx: Ctx, storeId: string): Promise<string | null> {
  const [s] = await ctx.db.select({ shop: shopifyStores.shop }).from(shopifyStores).where(eq(shopifyStores.id, storeId));
  return s?.shop ?? null;
}

// ---------------------------------------------------------------------------------------------------------------- restore
export interface RestoreArgs { change?: string | number; checkpoint?: number; dryRun?: boolean; force?: boolean; reason: string; actor?: string }
interface PlanStep { resource: string; label: string; operation: ShopifyChangeEntry["operation"]; action: "restore" | "skip" | "conflict" | "gone"; note?: string; conflictFields?: string[] }
export interface PlanChange { id: string; seq: number; title: string; steps: PlanStep[] }
export type RestoreOutcome =
  | { dryRun: true; wouldRestore: number; conflicts: number; changes: PlanChange[]; message: string }
  | { dryRun: false; restored: Array<{ changeId: string; seq: number; restoreChangeId: string; restoreSeq: number }>; failed: { changeId: string; seq: number; restoreChangeId: string; message: string } | null; changes: PlanChange[]; message: string };

const diffFields = (a: unknown, b: unknown): string[] => {
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return ["value"];
  const keys = new Set([...Object.keys(a as object), ...Object.keys(b as object)]);
  return [...keys].filter((k) => canonical((a as Record<string, unknown>)[k]) !== canonical((b as Record<string, unknown>)[k]));
};

async function planFor(ctx: Ctx, b: ShopBinding, rows: ChangeRow[], force: boolean): Promise<PlanChange[]> {
  const plan: PlanChange[] = [];
  // Changes are planned newest first. A record an earlier-planned (newer) change will put back to its BEFORE state must be
  // compared against that state, not against what the store holds now.
  const willBe = new Map<string, { field: string; state: unknown }>();
  for (const r of rows) {
    const steps: PlanStep[] = [];
    const entries = (Array.isArray(r.entries) ? (r.entries as StoredEntry[]) : []);
    for (const e of [...entries].reverse()) {
      const step = { resource: e.resource, label: e.label, operation: e.operation };
      if (!e.restorable || !e.inverse) { steps.push({ ...step, action: "skip", note: e.note ?? "Not restorable" }); continue; }
      const planned = willBe.get(e.target);
      if (planned) {
        // Same view of the record: compare with what the newer restore leaves behind. A different view cannot be predicted.
        if (planned.field === e.field && canonical(planned.state) !== canonical(e.after) && !force) {
          steps.push({ ...step, action: "conflict", note: "Changed after this edit by another change that is not being restored.", conflictFields: diffFields(e.after, planned.state) });
          continue;
        }
        steps.push({ ...step, action: "restore" });
        willBe.set(e.target, { field: e.field, state: e.before });
        continue;
      }
      const cur = await readState(ctx, b, e.field, e.target);
      if (!cur.ok) { steps.push({ ...step, action: "conflict", note: "Could not read the current state", conflictFields: [] }); continue; }
      if (cur.value == null && e.after != null) { steps.push({ ...step, action: "gone", note: "The record no longer exists, nothing to restore." }); continue; }
      if (canonical(cur.value) !== canonical(e.after)) {
        steps.push({
          ...step, action: force ? "restore" : "conflict",
          note: force ? "Changed since; force overwrites the newer edits." : "Changed since this edit; restoring would overwrite newer edits. Re-run with force to overwrite.",
          conflictFields: diffFields(e.after, cur.value),
        });
        if (force) willBe.set(e.target, { field: e.field, state: e.before });
        continue;
      }
      steps.push({ ...step, action: "restore" });
      willBe.set(e.target, { field: e.field, state: e.before });
    }
    plan.push({ id: r.id, seq: r.seq, title: r.title, steps });
  }
  return plan;
}

function mergeClassification(parts: MutationClassification[], title: string, force: boolean, plan: PlanChange[]): MutationClassification {
  const details = plan.flatMap((p) => [`#${p.seq} ${p.title}`, ...p.steps.filter((s) => s.action === "restore").slice(0, 5).map((s) => `  ${s.label}`)]);
  if (force) details.push("Overwrites newer edits made since.");
  return {
    risk: parts.some((p) => p.risk === "high") ? "high" : "normal", title, details: details.slice(0, 30),
    impact: parts.reduce<MutationClassification["impact"]>((a, p) => (["internal", "storefront", "customer", "money", "destructive"].indexOf(p.impact) > ["internal", "storefront", "customer", "money", "destructive"].indexOf(a) ? p.impact : a), "internal"),
    fields: [...new Set(parts.flatMap((p) => p.fields))], requiresApproval: parts.some((p) => p.requiresApproval), unknownFields: [...new Set(parts.flatMap((p) => p.unknownFields))],
  };
}

export async function restoreChanges(ctx: Ctx, b: ShopBinding, client: ClientIdentity, args: RestoreArgs): Promise<RestoreOutcome> {
  // 1. which changes
  let rows: ChangeRow[];
  if (args.checkpoint != null) {
    rows = await ctx.db.select().from(shopifyChanges)
      .where(and(eq(shopifyChanges.storeId, b.storeId), eq(shopifyChanges.status, "completed"), sql`${shopifyChanges.seq} > ${args.checkpoint}`, sql`${shopifyChanges.restoreOf} is null`))
      .orderBy(desc(shopifyChanges.seq));
    if (!rows.length) throw new ShopifyError("NOTHING_TO_RESTORE", `There are no completed changes after #${args.checkpoint}.`);
  } else if (args.change != null) {
    const r = await findChange(ctx, b.userId, b.storeId, args.change);
    if (!r) throw new ShopifyError("CHANGE_NOT_FOUND", "No change with that id or number in this store.");
    if (r.status === "restored") throw new ShopifyError("ALREADY_RESTORED", `Change #${r.seq} was already restored.`);
    if (r.status !== "completed") throw new ShopifyError("NOT_RESTORABLE", `Change #${r.seq} is ${r.status}; only completed changes can be restored.`);
    rows = [r];
  } else throw new ShopifyError("INVALID_ARGUMENT", "Pass change (id or number) or checkpoint (a change number).");

  // 2. plan (conflicts are detected before anything is asked or written)
  const plan = await planFor(ctx, b, rows, !!args.force);
  const conflicts = plan.flatMap((p) => p.steps).filter((s) => s.action === "conflict");
  const restorable = plan.flatMap((p) => p.steps).filter((s) => s.action === "restore");
  if (args.dryRun) {
    return {
      dryRun: true, wouldRestore: restorable.length, conflicts: conflicts.length, changes: plan,
      message: conflicts.length ? `${conflicts.length} record(s) changed since; restoring needs force:true and overwrites those edits.`
        : restorable.length ? `Would restore ${restorable.length} record(s) across ${plan.filter((p) => p.steps.some((s) => s.action === "restore")).length} change(s).` : "Nothing in these changes can be restored automatically.",
    };
  }
  if (conflicts.length) throw new ShopifyError("RESTORE_CONFLICT", `${conflicts.length} record(s) were changed after this edit. Run with dry_run to see them, or pass force:true to overwrite the newer edits.`, { plan });
  if (!restorable.length) throw new ShopifyError("NOT_RESTORABLE", "Nothing in these changes can be restored automatically (they were recorded only, or the records are gone).", { plan });

  // 3. classify the inverse mutations and ask once
  const limits = limitsFor(b);
  const parts: MutationClassification[] = [];
  for (const r of rows) {
    for (const e of (r.entries as StoredEntry[])) {
      if (!e.restorable || !e.inverse) continue;
      const i = inspectOperation(e.inverse.document, e.inverse.variables, null, limits);
      parts.push(classifyMutation(topLevelCalls(i.ast, i.operation, e.inverse.variables), { approvalMode: b.approvalMode, confirmHighRisk: b.confirmHighRisk }, client));
    }
  }
  const title = rows.length === 1 ? `Restore: ${rows[0]!.title}` : `Restore ${rows.length} changes back to #${args.checkpoint ?? rows[rows.length - 1]!.seq - 1}`;
  const cls = mergeClassification(parts, title, !!args.force, plan);
  const baseFor = (r: ChangeRow, fields: string[], doc: string, vars: string) => ({
    userId: b.userId, storeId: b.storeId, shop: b.shop, clientKind: client.kind, clientLabel: client.label, agentConnectionId: client.agentConnectionId ?? null,
    title: `Restore: ${r.title}`.slice(0, 300), reason: args.reason, risk: cls.risk, operationName: "restore", fields, docSha256: sha(doc), varsSha256: sha(vars), restoreOf: r.id,
  });

  let approval: ShopifyApprovalOutcome = "not_required";
  let approvalId: string | null = null;
  // The owner pressing Restore in the app is the approval; clients acting for them (Hermes, coding agents) go through the usual card.
  if (client.kind === "user") approval = "approved";
  else if (cls.requiresApproval) {
    const a = await requestApproval(ctx, b, client, cls, args.reason);
    approvalId = a.approvalId;
    if (a.outcome !== "approved") {
      const denied = a.outcome === "denied";
      const first = rows[0]!;
      const row = await insertChange(ctx, { ...baseFor(first, cls.fields, "restore", "{}"), status: denied ? "denied" : "rejected", approval: a.outcome, approvalId, finishedAt: new Date(ctx.clock.now()) });
      await announceChange(ctx, row, "shopify.restore", client, args.actor);
      const code = denied ? "APPROVAL_DENIED" : a.outcome === "timeout" ? "APPROVAL_TIMEOUT" : "APPROVAL_UNAVAILABLE";
      throw new ShopifyError(code, denied ? "The store owner denied this restore. Nothing was changed." : a.outcome === "timeout" ? "The store owner did not respond in time. Nothing was changed." : "The approval could not be completed. Nothing was changed.", { changeId: row.id });
    }
    approval = "approved";
  }

  // 4. run, newest first, one restore row per original change
  const restored: Array<{ changeId: string; seq: number; restoreChangeId: string; restoreSeq: number }> = [];
  let failed: { changeId: string; seq: number; restoreChangeId: string; message: string } | null = null;
  for (const orig of rows) {
    const steps = plan.find((p) => p.id === orig.id)!.steps;
    if (!steps.some((s) => s.action === "restore")) continue;
    const todo = [...(orig.entries as StoredEntry[])].reverse().filter((e) => e.restorable && e.inverse && steps.some((s) => s.resource === e.resource && s.label === e.label && s.action === "restore"));
    const docs = todo.map((e) => e.inverse!.document).join("\n");
    const row = await insertChange(ctx, { ...baseFor(orig, [...new Set(todo.map((e) => e.field))], docs, JSON.stringify(todo.map((e) => e.inverse!.variables))), status: "pending", approval, approvalId });
    const newEntries: StoredEntry[] = [];
    let last: NormalizedResult | null = null;
    let failure: string | null = null;
    let ambiguous = false;
    try {
      for (const e of todo) {
        const ran = await executeCaptured(ctx, b, e.inverse!.document, e.inverse!.variables, null);
        last = ran.result;
        if (!ran.result.ok) { failure = ran.result.user_errors[0]?.message ?? ran.result.errors[0]?.message ?? "Shopify rejected the restore."; break; }
        newEntries.push(...ran.entries);
      }
    } catch (err) {
      failure = err instanceof Error ? err.message.slice(0, 500) : "restore failed";
      ambiguous = errorCode(err) === "TRANSPORT_AMBIGUITY";
      if (errorCode(err) === "UNAUTHORIZED") await markNeedsAttention(ctx, b.storeId).catch(() => {});
    }
    if (failure) {
      const done = await finishChange(ctx, row.id, {
        status: ambiguous ? "ambiguous" : "rejected", entries: newEntries, requestId: last?.request_id ?? null,
        userErrors: (last?.user_errors ?? []).map((u) => ({ field: u.field ?? null, message: u.message })).concat([{ field: null, message: failure }]).slice(0, 20),
      });
      await announceChange(ctx, done, "shopify.restore", client, args.actor);
      failed = { changeId: orig.id, seq: orig.seq, restoreChangeId: done.id, message: failure };
      break;
    }
    const done = await finishChange(ctx, row.id, { status: "completed", entries: newEntries, requestId: last?.request_id ?? null });
    const [marked] = await ctx.db.update(shopifyChanges).set({ status: "restored" }).where(and(eq(shopifyChanges.id, orig.id), eq(shopifyChanges.status, "completed"))).returning();
    await announceChange(ctx, done, "shopify.restore", client, args.actor, { restored: orig.id });
    if (marked) await ctx.events.event(b.userId, "shopify_change", toChange(marked));
    restored.push({ changeId: orig.id, seq: orig.seq, restoreChangeId: done.id, restoreSeq: done.seq });
  }
  return {
    dryRun: false, restored, failed, changes: plan,
    message: failed ? `Restored ${restored.length} change(s), then stopped: ${failed.message}. Change #${failed.seq} was not fully restored; check the store before retrying.`
      : `Restored ${restored.length} change(s).`,
  };
}
