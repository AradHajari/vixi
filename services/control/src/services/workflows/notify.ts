// Workflow notification drafting, recipient resolution, message body extraction, and approval previews (BE-24).
import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import type { Ctx } from "../../context";
import { orgDomains, users } from "../../db/schema";
import { evaluate, exprRoots, render, stripTemplates, templateExprs } from "./expr";
import { mergePreview, type ShownValue } from "./preview";
import { StepError, wdeps } from "./deps";
import { approvalCovers, type WorkflowRow } from "./store";
import type { FileRef } from "./questionnaire";
import { effectOnce, type Exec, type Gate, type Node, type RunRow, type StepOutcome } from "./engine";

const truncateJson = (v: unknown, max = 6000) => { const s = JSON.stringify(v ?? null); return s.length > max ? `${s.slice(0, max)}…` : s; };

export type GateFn = (e: Exec, tool: string, args: Record<string, unknown>, platformTool: boolean, allowlistTool?: string) => Promise<Gate | StepOutcome>;

/** Dry-run stand-in for a field an agent step reports in a live run. Recognised by DRY_PLACEHOLDER. */
export const dryPlaceholder = (nodeId: string, field: string) => `[${nodeId} writes ${field === "summary" ? "this" : `the ${field}`} in a live run]`;
export const DRY_PLACEHOLDER = /^\[[\w$-]+ writes .+ in a live run\]$/;
/** A step that didn't really run: simulated in a dry run, or turned into a proposal in shadow mode. */
export const notRun = (v: unknown) => !!v && typeof v === "object" && ((v as { dryRun?: unknown }).dryRun === true || (v as { proposed?: unknown }).proposed === true);

/**
 * The `{{templates}}` in `v` that only a real run can fill: in a dry run, ones that give an agent step's placeholder;
 * and ones that come out empty from a step that was simulated or only proposed (shadow). They're shown as
 * "(from x at run time)" instead of failing; a step that would actually send with one of them still fails (nodeNotify).
 */
export function liveOnly(e: Exec, v: unknown): Set<string> {
  const out = new Set<string>();
  for (const ex of templateExprs(v)) {
    let val: unknown = null;
    try { val = evaluate(ex, e.scope); } catch { continue; }
    if (e.dry && typeof val === "string" && DRY_PLACEHOLDER.test(val.trim())) out.add(ex);
    else if ((val == null || val === "" || (Array.isArray(val) && !val.length)) && exprRoots(ex).some((r) => notRun(e.scope[r]))) out.add(ex);
  }
  return out;
}
const atRunTime = (exprs: Iterable<string>) => [...exprs].map((ex) => `(from ${ex} at run time)`);

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface Recipients { emails: string[]; unresolved: Array<{ expr?: string; text: string }>; routedToOwner: string[]; atRunTime: string[] }

/**
 * notify `to`: "owner" (also when `to` is absent) / "requester" / member ids / email addresses / `{{templates}}`.
 * What a template gives must be addresses or member ids (anything else is unresolved, never guessed). Literal role
 * words that aren't wired up yet (kits: "manager", "leadership") go to the owner and are recorded as `routedToOwner`.
 */
export async function recipients(ctx: Ctx, w: WorkflowRow, run: RunRow, raw: unknown, scope: Record<string, unknown>, later: ReadonlySet<string> = new Set()): Promise<Recipients> {
  const templated = raw != null && JSON.stringify(raw).includes("{{");
  const flat = (v: unknown): unknown[] => Array.isArray(v) ? v.flatMap(flat) : typeof v === "string" ? v.split(/[,;\s]+/) : v == null ? [] : [v];
  // `later` (dry runs only): templates a live run fills, left out here and reported as atRunTime.
  const list = flat(raw == null ? "owner" : render(stripTemplates(raw, later), scope)).filter((x) => x !== "");
  if (!list.length && !templated) list.push("owner");
  const ids = new Set<string>();
  const emails = new Set<string>();
  const unresolved: Array<{ expr?: string; text: string }> = [];
  const routedToOwner: string[] = [];
  // Every template must give someone: `["owner", "{{trigger.cc}}"]` with no cc fails rather than quietly mailing fewer people.
  if (templated) for (const ex of templateExprs(raw)) {
    if (later.has(ex)) continue;
    let v: unknown = null;
    try { v = evaluate(ex, scope); } catch { /* checked at save */ }
    if (flat(v).every((x) => x === "")) unresolved.push({ expr: ex, text: `{{${ex}}} was empty` });
  }
  for (const x of list) {
    if (typeof x !== "string") unresolved.push({ text: `${truncateJson(x, 80)} isn't an email address or a member` });
    else if (EMAIL.test(x)) emails.add(x.toLowerCase());
    else if (UUID.test(x)) ids.add(x);
    else if (x === "owner") ids.add(w.ownerId);
    else if (x === "requester" || x === "trigger") ids.add(run.triggeredBy ?? w.ownerId);
    else if (templated) unresolved.push({ text: `"${x}" isn't an email address or a member` });
    else { ids.add(w.ownerId); routedToOwner.push(x); }
  }
  if (ids.size) {
    const rows = await ctx.db.select({ id: users.id, email: users.email, kind: users.kind, org: users.orgId }).from(users).where(inArray(users.id, [...ids]));
    const found = new Set<string>();
    for (const r of rows) if (r.kind === "person" && r.org === w.orgId) { emails.add(r.email.toLowerCase()); found.add(r.id); }
    for (const id of ids) if (!found.has(id)) unresolved.push({ text: `${id} isn't a member` });
  }
  return { emails: [...emails].sort(), unresolved, routedToOwner: [...new Set(routedToOwner)], atRunTime: atRunTime(new Set(later)) };
}

const asText = (v: unknown) => (v == null ? "" : typeof v === "string" ? v : typeof v === "object" ? JSON.stringify(v) : String(v));
const showConfig = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v ?? ""));
const BODY_KEYS = ["reply", "text", "summary"] as const;
/** Steps a message body passes through rather than comes from. */
const PASS_THROUGH = new Set(["approval", "condition", "notify"]);

/**
 * What a notify step sends: `body` (or `text`) when configured (it must not render empty), else the nearest earlier step's
 * reply / text / summary (past approvals, conditions and other notifications). Never a JSON dump of a step's output.
 */
export function messageBody(e: Exec, node: Node): { text: string; pending: boolean } | StepOutcome {
  const cfg = node.config as { body?: unknown; text?: unknown };
  const empty = (what: string): StepOutcome => ({
    kind: "fail", code: "empty_message", error: "The message to send was empty.", fault: "their",
    detail: what || "No earlier step gives a reply, text or summary to send",
  });
  const configured = cfg.body ?? cfg.text; // `text` is the Slack-style name for the same thing
  if (configured != null) {
    const body = asText(render(configured, e.scope));
    if (body.trim()) return { text: body, pending: false };
    const later = liveOnly(e, configured);
    return later.size ? { text: atRunTime(later).join(" "), pending: true } : empty(showConfig(configured));
  }
  const parents = (id: string) => e.graph.nodes.filter((n) => n.next.includes(id));
  const seen = new Set<string>();
  let frontier = parents(node.id);
  while (frontier.length) {
    const from: Node[] = [];
    const up: Node[] = [];
    for (const p of frontier) {
      if (seen.has(p.id)) continue;
      seen.add(p.id);
      if (PASS_THROUGH.has(p.type)) up.push(...parents(p.id));
      else if (e.scope[p.id] !== undefined) from.push(p);
    }
    if (from.length) {
      for (const p of from) {
        const out = e.scope[p.id] as Record<string, unknown> | null;
        for (const k of BODY_KEYS) if (typeof out?.[k] === "string" && (out[k] as string).trim()) return { text: out[k] as string, pending: false };
      }
      const sim = from.filter((p) => notRun(e.scope[p.id]));
      if (sim.length) return { text: `(the message ${sim.map((p) => p.id).join(", ")} gives at run time)`, pending: true };
      return empty(`${from.map((p) => p.id).join(", ")} had no reply, text or summary`);
    }
    frontier = up;
  }
  return empty("");
}

/** "{{trigger.customer_email}}" -> "the customer email"; a step's field names the step too ("the email from get_order"). */
export function humanField(expr: string, triggerId?: string): string {
  const parts = expr.trim().split(".");
  const field = (parts[parts.length - 1] ?? expr).replace(/[_-]+/g, " ").trim() || "address";
  const root = parts.length > 1 ? parts[0]! : null;
  return `the ${field}${root && root !== "trigger" && root !== triggerId ? ` from ${root}` : ""}`;
}
const joinWords = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}` : xs[0] ?? "");

/** Plain-language reason (the raw templates stay in `detail`). */
const noRecipient = (to: unknown, r: Recipients, triggerId?: string): StepOutcome => {
  const empty = r.unresolved.filter((u) => u.expr).map((u) => humanField(u.expr!, triggerId));
  const other = r.unresolved.filter((u) => !u.expr);
  const because = empty.length ? `${joinWords(empty)} ${empty.length > 1 ? "were" : "was"} empty`
    : other.length ? other.map((u) => u.text).join("; ")
    : to == null ? "no recipient was set" : "the recipient was empty";
  return {
    kind: "fail", code: "no_recipient", fault: "their",
    error: `I couldn't tell who to email, because ${because}.`,
    detail: r.unresolved.length ? `Unresolved: ${r.unresolved.map((u) => u.text).join("; ")}` : `Unresolved: ${showConfig(to)} was empty`,
  };
};

/** `pending`: the recipients or message that only a real run fills (see liveOnly); fine to preview or propose, never to send. */
type Draft = { pending: { to: boolean; body: boolean } } & (
  | { channel: "email"; to: string[]; subject: string; body: string; routedToOwner: string[] }
  | { channel: "slack"; to: string; target: string; threadTs: string | null; body: string });

/** Renders a notify step (recipients, subject, message) against the current scope: what it would send right now. */
export async function notifyDraft(e: Exec, node: Node): Promise<Draft | StepOutcome> {
  const cfg = node.config as { channel: "email" | "slack"; to?: unknown; subject?: unknown; channelId?: unknown };
  const m = messageBody(e, node);
  if ("kind" in m) return m;
  const body = m.text;
  if (cfg.channel === "email") {
    const r = await recipients(e.ctx, e.w, e.run, cfg.to, e.scope, liveOnly(e, cfg.to));
    if (r.unresolved.length || !(r.emails.length + r.atRunTime.length)) return noRecipient(cfg.to, r, e.graph.nodes.find((n) => n.type === "trigger")?.id);
    return { channel: "email", to: [...r.emails, ...r.atRunTime], subject: asText(render(cfg.subject ?? "", e.scope)).trim() || e.w.name, body, routedToOwner: r.routedToOwner,
      pending: { to: r.atRunTime.length > 0, body: m.pending } };
  }
  const trig = (e.run.triggerPayload ?? {}) as { channel?: string; ts?: string; threadTs?: string };
  const toRaw = asText(render(cfg.to ?? "thread", e.scope)) || "thread";
  const channel = toRaw === "thread" || toRaw === "trigger" ? trig.channel : typeof cfg.channelId === "string" ? asText(render(cfg.channelId, e.scope)) : toRaw;
  if (!channel) return { kind: "fail", code: "no_recipient", error: `No Slack channel for "${toRaw}" (set config.channelId)`, fault: "their" };
  return { channel: "slack", to: toRaw, target: channel, threadTs: toRaw === "thread" ? (trig.threadTs ?? trig.ts ?? null) : null, body, pending: { to: false, body: m.pending } };
}

function fileLinks(ctx: Ctx, files: unknown, run: RunRow): string {
  if (!Array.isArray(files) || !files.length) return "";
  const base = `${ctx.env.HERMES_WEB_URL.replace(/\/$/, "")}/app/work/workflows/runs/${run.id}`;
  return `\n\nFiles:\n${(files as FileRef[]).map((f) => `- ${f.filename}`).join("\n")}\n${base}`;
}

export async function nodeNotify(e: Exec, gate: GateFn): Promise<StepOutcome> {
  const { ctx, run, w } = e;
  const cfg = e.node.config as { attachments?: unknown };
  const d = await notifyDraft(e, e.node);
  if ("kind" in d) return d;
  // Only reached with a real send: a step that didn't really run can't have given the address or the message.
  const unfilled = (): StepOutcome | null => e.dry ? null
    : d.pending.to ? { kind: "fail", code: "no_recipient", fault: "their", error: "Couldn't find who to email: the step that gives the address didn't run.", detail: String(d.to) }
    : d.pending.body ? { kind: "fail", code: "empty_message", fault: "their", error: "The message to send was empty: the step that writes it didn't run.", detail: d.body }
    : null;
  if (d.channel === "email") {
    const { to, subject, body } = d;
    const routed = d.routedToOwner.length ? { routedToOwner: d.routedToOwner.join(", ") } : {};
    const attachments = render(cfg.attachments ?? null, e.scope);
    // Mail only to the org's own people is an internal notification; anything else is an outbound send.
    const domains = (await ctx.db.select({ d: orgDomains.domain }).from(orgDomains).where(and(eq(orgDomains.orgId, w.orgId), isNotNull(orgDomains.verifiedAt)))).map((x) => x.d.toLowerCase());
    const members = new Set((await ctx.db.select({ email: users.email }).from(users).where(and(eq(users.orgId, w.orgId), inArray(sql`lower(${users.email})`, to)))).map((u) => u.email.toLowerCase()));
    const internal = to.every((a) => members.has(a) || domains.some((dm) => a.endsWith(`@${dm}`)));
    const g = await gate(e, internal ? "notify_internal" : "notify_email", { to, subject, body }, true);
    if (!("go" in g)) return g;
    const stop = unfilled();
    if (stop) return { ...stop, policy: g.policy };
    const msg = { subject: String(g.args.subject), text: `${String(g.args.body)}${fileLinks(ctx, attachments, run)}` };
    if (e.dry) return { kind: "done", output: { dryRun: true, to, ...routed }, dryRun: true, wouldDo: { email: { to, ...msg } }, policy: g.policy };
    const sent = await effectOnce(ctx, run, e.node.id, `${e.st.idemKey}:email`, async () => {
      if (!ctx.email.sendNotice) throw new StepError("Email isn't configured", { fault: "our" });
      for (const addr of to) await ctx.email.sendNotice(addr, { kind: "workflow", subject: msg.subject, text: msg.text, url: `${ctx.env.HERMES_WEB_URL.replace(/\/$/, "")}/app/work/workflows/runs/${run.id}`, idempotencyKey: `${e.st.idemKey}:${addr}` });
      return { sent: to.length, to };
    }, { ex: e.ex });
    return { kind: "done", output: { ...sent, ...routed }, policy: g.policy };
  }
  const { target: channel, threadTs, body } = d;
  const g = await gate(e, "notify_slack", { channel, text: body }, true);
  if (!("go" in g)) return g;
  const stop = unfilled();
  if (stop) return { ...stop, policy: g.policy };
  if (e.dry) return { kind: "done", output: { dryRun: true, channel }, dryRun: true, wouldDo: { slack: { channel, threadTs, text: g.args.text } }, policy: g.policy };
  const slack = wdeps(ctx).slack;
  if (!slack) return { kind: "fail", error: "Slack isn't connected for this organization yet.", fault: "their", policy: g.policy };
  const r = await effectOnce(ctx, run, e.node.id, `${e.st.idemKey}:slack`, () => slack.post({ orgId: w.orgId, channel, threadTs, text: String(g.args.text), idemKey: e.st.idemKey }), { ex: e.ex });
  return { kind: "done", output: { posted: true, channel, ts: r.ts ?? null }, policy: g.policy };
}

const SIMPLE_PATH = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/;

/**
 * What an approver sees: each `show` path under its last name ("draft_reply.reply" → reply, missing → null, shown as a
 * dash), and for every notification the approval covers, exactly what it will send (to, subject, message), or the
 * `problem` that stops it from sending.
 */
export async function approvalPreview(e: Exec, cfg: { show?: string[]; covers?: string[] }): Promise<{ show: Record<string, unknown>; recipientKeys: string[] }> {
  const shown: ShownValue[] = [];
  for (const p of cfg.show ?? []) {
    let v: unknown = null;
    try { v = evaluate(p, e.scope); } catch { /* checked at save */ }
    shown.push({ key: SIMPLE_PATH.test(p.trim()) ? p.trim().split(".").pop()! : p, path: p.trim(), value: v });
  }
  if (!cfg.show?.length) for (const n of e.graph.nodes) if (n.next.includes(e.node.id)) shown.push({ key: n.id, path: n.id, value: e.scope[n.id] });
  // What the covered notifications will send. Two that differ on a key are told apart by node id, never numbered.
  const sent: Record<string, unknown> = {};
  const recipientKeys: string[] = [];
  const put = (node: string, key: string, v: unknown) => {
    const k = !(key in sent) || JSON.stringify(sent[key]) === JSON.stringify(v) ? key : `${node}.${key}`;
    sent[k] = v;
    return k;
  };
  const covers = approvalCovers(e.graph, e.node);
  for (const n of e.graph.nodes) {
    if (n.type !== "notify" || !covers.includes(n.id)) continue;
    const d = await notifyDraft(e, n);
    if ("kind" in d) { if (d.kind === "fail") put(n.id, "problem", d.error); continue; }
    recipientKeys.push(put(n.id, "to", d.channel === "email" ? d.to : d.target));
    if (d.channel === "email") put(n.id, "subject", d.subject);
    put(n.id, "message", d.body);
  }
  return { show: mergePreview(sent, shown), recipientKeys };
}
