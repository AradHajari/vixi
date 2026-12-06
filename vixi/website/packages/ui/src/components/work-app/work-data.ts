// View helpers over the control API shapes (@hermes/protocol types via @hermes/client): labels and summaries the
// API leaves to the client (names come from the people directory in org.tsx, `who`).
import { orgHasFeature, type OrgFeature, type OrgPlanId } from "@hermes/protocol";
import type { Space, ApprovalDto, AuditEventDto, Kit, RunStatus, Source, StepErrorCode, StepState, WorkflowGraph, WorkflowNodeType as NodeType, WorkflowRunDto } from "@hermes/client";

// ---- workflow view models (the graph view needs a label per node; runs show steps in graph order)
export type { NodeType };
export interface FlowNode { id: string; type: NodeType; config: { label: string; detail?: string; tool?: string; [k: string]: unknown }; next: string[] }
export interface FlowGraph { nodes: FlowNode[] }
export interface RunEvidence { kind: "screenshot" | "text"; label: string; ref?: string; text?: string }
export interface RunStep {
  nodeId: string; label: string; type: NodeType; status: StepState["status"]; startedAt: string | null; finishedAt: string | null; durationMs: number | null;
  output: string | null; wouldDo: string | null; attempts: number; idempotencyKey: string; costCents: number; evidence: RunEvidence[]; error: string | null; fault: "our" | "their" | null;
  /** Translatable reason (`stepError.<code>`) and the technical text behind it. */
  code: StepErrorCode | null; detail: string | null;
}
const show = (v: unknown): string | null => {
  if (v === undefined || v === null) return null;
  if (typeof v === "string") return v;
  if (typeof v === "object" && v && "summary" in v && typeof (v as { summary: unknown }).summary === "string") return (v as { summary: string }).summary;
  if (typeof v === "object" && v && "text" in v && typeof (v as { text: unknown }).text === "string") return (v as { text: string }).text;
  const j = JSON.stringify(v);
  return j.length > 280 ? `${j.slice(0, 277)}…` : j;
};
/** A run's step states (keyed by node id) in graph order, with labels from the graph. */
export function runSteps(run: Pick<WorkflowRunDto, "steps">, graph: FlowGraph): RunStep[] {
  return graph.nodes.filter((n) => run.steps[n.id]).map((n) => {
    const st = run.steps[n.id]!;
    const ms = st.startedAt && st.finishedAt ? Date.parse(st.finishedAt) - Date.parse(st.startedAt) : null;
    return {
      nodeId: n.id, label: n.config.label, type: n.type, status: st.status, startedAt: st.startedAt ?? null, finishedAt: st.finishedAt ?? null, durationMs: ms,
      output: show(st.output), wouldDo: st.dryRun ? show(st.wouldDo) : null, attempts: st.attempts, idempotencyKey: st.idemKey, costCents: st.costCents ?? 0,
      evidence: st.evidenceRef ? [{ kind: "screenshot", label: tt("screenshot"), ref: st.evidenceRef }] : [], error: st.error ?? null, fault: st.fault ?? null,
      code: st.code ?? null, detail: st.detail ?? null,
    };
  });
}

/** A failed step's message in the viewer's language when it has a code, else the server's text. */
export const stepErrorText = (s: Pick<RunStep, "code" | "error">, tr: (key: string) => string) => (s.code ? tr(`stepError.${s.code}`) : s.error ?? "");

/** A run's error: "<step>: <plain reason>" when the failed step has a code, else the server's text. */
export function runErrorText(run: Pick<WorkflowRunDto, "steps" | "error"> & { errorCode?: WorkflowRunDto["errorCode"]; errorStep?: WorkflowRunDto["errorStep"] }, graph: FlowGraph, tr: (key: string) => string): string | null {
  const failed = runSteps(run, graph).find((s) => s.status === "failed" && s.code);
  if (failed) return `${failed.label}: ${stepErrorText(failed, tr)}`;
  // Lists fetch runs without step detail: the run itself carries the code.
  if (run.errorCode) {
    const label = graph.nodes.find((n) => n.id === run.errorStep)?.config.label;
    return label ? `${label}: ${tr(`stepError.${run.errorCode}`)}` : tr(`stepError.${run.errorCode}`);
  }
  return run.error;
}

const TEMPLATE = /\{\{\s*([^{}]+?)\s*\}\}/g;
/** Keys whose whole value is an expression (conditions, approval `show`, transform inputs). */
const BARE_KEYS = new Set(["if", "show", "set", "from", "rows", "answers", "files", "gaps"]);
/** The fields steps read from the trigger (`{{trigger.question}}`, or by the trigger step's id), for the webhook card. */
export function triggerFields(graph: Pick<FlowGraph, "nodes">): string[] {
  const roots = new Set(["trigger", ...graph.nodes.filter((n) => n.type === "trigger").map((n) => n.id)]);
  const out = new Set<string>();
  const scan = (expr: string) => {
    for (const m of expr.matchAll(/(?<![\w.$])([A-Za-z_$][\w$]*)\.([A-Za-z_$][\w$]*)/g)) if (roots.has(m[1]!) && !m[2]!.startsWith("_")) out.add(m[2]!);
  };
  const walk = (v: unknown, bare: boolean, depth = 0): void => {
    if (depth > 10) return;
    if (typeof v === "string") { if (v.includes("{{")) for (const m of v.matchAll(TEMPLATE)) scan(m[1]!); else if (bare) scan(v); }
    else if (Array.isArray(v)) v.forEach((x) => walk(x, bare, depth + 1));
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, bare || BARE_KEYS.has(k), depth + 1);
  };
  for (const n of graph.nodes) walk(n.config, false);
  return [...out];
}
export const RUN_LABEL = labelMap({ queued: 1, running: 1, waiting: 1, succeeded: 1, failed: 1, cancelled: 1, refused: 1 }, (k) => tt(`run.${k}`)) as Record<RunStatus, string>;
export const RUN_TONE: Record<RunStatus, "ok" | "warn" | "bad" | "accent" | undefined> = { queued: undefined, running: "accent", waiting: "warn", succeeded: "ok", failed: "bad", cancelled: undefined, refused: "bad" };
/** "Every Monday at 08:00", "When an email arrives"… from a trigger config. */
export function triggerText(t: Record<string, unknown> | null | undefined) {
  if (!t) return tt("trigger.manual");
  if (typeof t.label === "string") return t.label;
  return triggerLabel(t);
}
import { kitT, labelMap, money, PROVIDER } from "./kit";

/** Translated text from the shell's bound translator (app.work.kit.data.*); the key itself before the shell has rendered. */
const tt = (key: string, vars?: Record<string, string | number>) => kitT()?.(`data.${key}`, vars) ?? key;
const has = (key: string) => kitT()?.has(`data.${key}`) ?? false;

type Who = (id: string | null | undefined, fallback?: string) => string;

/** Glyph per starter kit (the kits carry no icon). */
export const KIT_GLYPH: Record<string, string> = {
  "ask-company": "chat", "security-questionnaire": "shield", "onboarding-buddy": "sparkle", "crm-hygiene": "edit", "weekly-status": "receipt",
  "support-copilot": "chat", "finance-ap": "bank", "meeting-notes": "clock", "eng-triage": "terminal", "it-access": "key",
};
export const kitGlyph = (id: string | null | undefined) => (id && KIT_GLYPH[id]) || "bot";
/** Kit connection requirements as provider ids for the UI (`anyOf` alternatives become one row). */
export const kitConnections = (k: Kit) => k.requiredConnections.map((c) => ({ providers: c.anyOf, why: c.why }));

/** Teammate avatar tone from its id (the API's `avatar` is an image URL, usually null). */
const TONES = ["violet", "sky", "mint", "peach"];
export const toneOf = (id: string) => TONES[[...id].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7) % TONES.length]!;

const sentence = (t: string) => { const s = (t.match(/[^.!?\n]+[.!?]?/)?.[0] ?? t).trim(); return s.length > 70 ? `${s.slice(0, 67)}…` : s; };
/** A protocol workflow graph (kits) as a labelled UI graph. */
export function flowFromKit(g: WorkflowGraph): FlowGraph {
  return {
    nodes: g.nodes.map((n) => {
      const c = n.config as Record<string, unknown>;
      const label = typeof c.label === "string" ? c.label
        : n.type === "trigger" ? triggerLabel(c)
        : typeof c.instructions === "string" ? sentence(c.instructions)
        : typeof c.tool === "string" ? c.tool
        : typeof c.source === "string" ? tt("flow.get", { source: c.source })
        : typeof c.approver === "string" ? tt("flow.approves", { approver: c.approver })
        : typeof c.if === "string" ? tt("flow.if", { cond: c.if })
        : typeof c.channel === "string" ? tt("flow.notify", { channel: c.channel })
        : n.id.replace(/_/g, " ");
      return { id: n.id, type: n.type as NodeType, config: { ...c, label }, next: n.next };
    }),
  };
}
export function triggerLabel(c: Record<string, unknown>) {
  switch (c.kind) {
    case "schedule": return tt("trigger.schedule", { cron: String(c.cron) });
    case "email": return tt("trigger.email");
    case "slack": return tt("trigger.slack", { event: String(c.event ?? tt("trigger.slackDefaultEvent")) });
    case "webhook": return tt("trigger.webhook");
    case "event": return tt("trigger.event", { source: String(c.source), event: String(c.event) });
    case "file": return tt("trigger.file");
    default: return tt("trigger.manual");
  }
}

/** A source's display name: `config.label` if set, else the provider and what it covers. */
export function sourceLabel(src: Pick<Source, "provider" | "config">) {
  const c = src.config ?? {};
  if (typeof c.label === "string" && c.label) return c.label;
  const p = PROVIDER[src.provider]?.label ?? src.provider;
  const n = (k: string) => (Array.isArray(c[k]) ? (c[k] as unknown[]).length : 0);
  if (src.provider === "upload") return tt("source.uploaded");
  if (n("folderIds")) return tt("source.folders", { provider: p, count: n("folderIds") });
  if (n("fileIds")) return tt("source.files", { provider: p, count: n("fileIds") });
  if (n("channelIds")) return tt("source.channels", { provider: p, count: n("channelIds") });
  return p;
}
export const sourceReady = (s: Pick<Source, "status">) => s.status !== "syncing" && s.status !== "error" && s.status !== "paused";

const humanTool = (tool: string) => {
  const [app, ...rest] = tool.split(".");
  const act = rest.join(".") || app!;
  const verb = has(`verb.${act}`) ? tt(`verb.${act}`) : act.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
  return rest.length ? tt("toolWithApp", { verb, app: app! }) : verb;
};
/** Money in an approval's arguments (`amountMinor` or `amount` + `currency`, payee/vendor/to). */
export function moneyOf(a: Pick<ApprovalDto, "argsPreview" | "requiresPasskey">): { amountMinor: number; currency: string; payee: string } | null {
  const p = a.argsPreview as Record<string, unknown>;
  const minor = typeof p.amountMinor === "number" ? p.amountMinor : typeof p.amount === "number" ? Math.round(p.amount * 100) : null;
  if (minor === null) return null;
  const payee = [p.payee, p.vendor, p.merchant, p.to].find((x) => typeof x === "string") as string | undefined;
  return { amountMinor: minor, currency: typeof p.currency === "string" ? p.currency.toUpperCase() : "USD", payee: payee ?? tt("thePayee") };
}
/** "Pay Hexcore Motors $1,240.00", "Post (slack) to #sales", … from the tool and its arguments. */
export function approvalTitle(a: Pick<ApprovalDto, "tool" | "argsPreview" | "requiresPasskey">) {
  const m = moneyOf(a);
  const p = a.argsPreview as Record<string, unknown>;
  if (m && (a.requiresPasskey || /pay/.test(a.tool))) return tt("payTitle", { payee: m.payee, amount: money(m.amountMinor, { exact: true, currency: m.currency }) });
  const target = [p.channel, Array.isArray(p.to) ? p.to.join(", ") : p.to, p.site, p.workflow, p.vendor].find((x) => typeof x === "string" && x) as string | undefined;
  return target ? tt("toolTarget", { verb: humanTool(a.tool), target }) : humanTool(a.tool);
}
/** Where the request came from: a task, a workflow run or a chat. */
export function runLabel(a: Pick<ApprovalDto, "runRef">) {
  const r = a.runRef as Record<string, unknown>;
  if (r.workflowRunId) return tt("runLabel.workflow");
  if (r.taskId) return tt("runLabel.task");
  if (r.sessionId) return tt("runLabel.chat");
  return tt("runLabel.request");
}

/** One readable line for an audit row: who did what, plus the most useful detail from `meta`. */
export function auditSummary(e: AuditEventDto, who: Who) {
  const actor = e.actor === "system" || e.actor.startsWith("system:") ? "Vixi AI" : who(e.userId, e.actor.startsWith("agent:") ? tt("audit.aTeammate") : tt("audit.someone"));
  const m = (e.meta ?? {}) as Record<string, unknown>;
  const base = has(`action.${e.action.replace(/\./g, "_")}`) ? tt(`action.${e.action.replace(/\./g, "_")}`)
    : e.action.startsWith("kill.") ? tt("audit.killSwitch", { what: e.action.slice(5) })
    : e.action.startsWith("tool.") || e.action.startsWith("browser.") ? tt("audit.ran", { what: e.action.replace(/^tool\./, "") })
    : e.action;
  const detail = typeof m.tool === "string" ? m.tool : typeof m.name === "string" ? m.name : typeof m.resource === "string" ? m.resource : typeof m.url === "string" ? m.url : typeof m.kind === "string" ? m.kind : typeof m.reason === "string" ? m.reason : null;
  const d = detail && !base.includes(detail) ? detail : null;
  const vars = { actor, action: base, detail: d ?? "", name: e.onBehalfOf ? who(e.onBehalfOf) : "" };
  return tt(d ? (e.onBehalfOf ? "audit.lineDetailFor" : "audit.lineDetail") : e.onBehalfOf ? "audit.lineFor" : "audit.line", vars);
}
export const auditRisk = (e: AuditEventDto) => {
  const r = (e.meta as Record<string, unknown> | null)?.risk;
  return r && typeof r === "object" && "score" in r ? (r as ApprovalDto["risk"]) : null;
};

// ---- seats and plan locks (pure: the invite dialog, Billing and the Admin nav share them)

/** Seat count to buy so `needed` more seat-using invites fit: never below the plan minimum (Team: 2). */
export function seatsToBuy(p: { minSeats: number; seatsUsed: number; seats: number; needed: number }): { seats: number; delta: number } {
  const seats = Math.max(p.minSeats, p.seats, p.seatsUsed + Math.max(0, p.needed));
  return { seats, delta: seats - p.seats };
}

/**
 * Invite pre-flight: the typed addresses the server will actually invite (it skips current members, AI teammates and
 * addresses with a pending invite: `taken`) and how many of those don't fit in the free seats.
 */
export function invitePreflight(emails: string[], taken: ReadonlySet<string>, freeSeats: number): { fresh: string[]; over: number } {
  const fresh = emails.filter((e) => !taken.has(e.toLowerCase()));
  return { fresh, over: Math.max(0, fresh.length - Math.max(0, freeSeats)) };
}

/** People a 402 seat shortage was for. The server's `needed` is the shortfall (used + people - total), so undo that. */
export function peopleFromShortage(d: { used: number; total: number; needed: number }): number {
  return Math.max(1, d.needed + d.total - d.used);
}

/** True when the org's plan doesn't include `feature` yet (the section shows a plan lock instead of its form). */
export function planLocked(plan: OrgPlanId, feature: OrgFeature): boolean {
  return !orgHasFeature(plan, feature);
}

/** Spaces that can be assigned to a teammate: shared ones the caller belongs to (never a personal Space). */
export function assignableSpaces(spaces: Space[]): Space[] {
  return spaces.filter((s) => s.kind !== "personal" && !!s.role);
}
