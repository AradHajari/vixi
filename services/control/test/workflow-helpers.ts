// Shared setup for the workflow suites (E2.4/E2.5): fake connector gateway, Slack sender, knowledge service and LLM,
// a per-app queue prefix, a worker with fast retries, and polling helpers.
import { randomBytes } from "node:crypto";
import type { WorkflowRunDto } from "@hermes/protocol";
import { eq } from "drizzle-orm";
import { workflowRuns } from "../src/db/schema";
import { type ConnectorGateway, type KnowledgeAnswer, type KnowledgeService, type SlackSender, StepError, type WorkflowLlm, setWorkflowDeps } from "../src/services/workflows/deps";
import { configureWorkflows, startWorkflowWorker, type WorkerOptions } from "../src/services/workflows/queue";
import type { TestApp } from "./helpers";

export class FakeGateway implements ConnectorGateway {
  fetches: Array<{ source: string; config: Record<string, unknown>; idemKey: string }> = [];
  calls: Array<{ tool: string; args: Record<string, unknown>; idemKey: string }> = [];
  /** Effects actually applied (an Idempotency-Key is applied once). */
  applied = new Map<string, unknown>();
  failures: Array<{ tool?: string; times: number; transient: boolean; fault?: "our" | "their"; message?: string }> = [];
  data: Record<string, unknown> = {};
  handles(kind: "fetch" | "tool", name: string) { return kind === "tool" ? name === "connected_api" : !name.startsWith("knowledge."); }
  async fetch(r: { source: string; config: Record<string, unknown>; idemKey: string }) {
    this.fetches.push({ source: r.source, config: r.config, idemKey: r.idemKey });
    return { data: this.data[r.source] ?? { items: [{ title: `from ${r.source}` }] } };
  }
  async call(r: { tool: string; args: Record<string, unknown>; idemKey: string }) {
    this.calls.push({ tool: r.tool, args: r.args, idemKey: r.idemKey });
    const f = this.failures.find((x) => x.times > 0 && (!x.tool || x.tool === r.tool));
    if (f) { f.times--; throw new StepError(f.message ?? "upstream 503", { transient: f.transient, fault: f.fault ?? (f.transient ? "our" : "their") }); }
    if (!this.applied.has(r.idemKey)) this.applied.set(r.idemKey, { ok: true, n: this.applied.size + 1 });
    return { result: this.applied.get(r.idemKey), costCents: 2 };
  }
}

export class FakeSlack implements SlackSender {
  posts: Array<{ channel: string; threadTs?: string | null; text: string; idemKey: string }> = [];
  async post(m: { channel: string; threadTs?: string | null; text: string; idemKey: string }) { this.posts.push(m); return { ts: `${this.posts.length}.0` }; }
}

/** Deterministic knowledge: exact-match verified answers, keyword-sourced answers, everything else a gap. */
export class FakeKnowledge implements KnowledgeService {
  asked: string[] = [];
  gaps: Array<{ question: string; assignee: string | null; spaceId: string | null }> = [];
  constructor(public verified: Record<string, string> = {}, public docs: Array<{ keyword: RegExp; answer: string; title: string; spaceId?: string | null }> = []) {}
  async verifiedAnswer(q: { question: string }): Promise<KnowledgeAnswer | null> {
    const v = this.verified[q.question];
    return v ? { answer_md: v, citations: [{ n: 1, title: "Verified answer" }], confidence: 0.95, verifiedAnswerId: `va-${Object.keys(this.verified).indexOf(q.question)}` } : null;
  }
  async answer(q: { question: string }): Promise<KnowledgeAnswer> {
    this.asked.push(q.question);
    const d = this.docs.find((x) => x.keyword.test(q.question));
    if (!d) return { answer_md: "I couldn't find this written down.", citations: [], confidence: 0.1, restrictedHints: [] };
    return { answer_md: `${d.answer} [1]`, citations: [{ n: 1, title: d.title, url: `https://docs.test/${encodeURIComponent(d.title)}`, spaceId: d.spaceId ?? null }], confidence: 0.9, spaceId: d.spaceId ?? null };
  }
  async search() { return { results: [] }; }
  async openGap(g: { question: string; assignee: string | null; spaceId: string | null }) { this.gaps.push(g); return { id: `gap-${this.gaps.length}` }; }
}

export class ScriptedLlm implements WorkflowLlm {
  calls: string[] = [];
  constructor(private replies: string[]) {}
  async complete(req: { messages: Array<{ content: string }> }) {
    this.calls.push(req.messages.map((m) => m.content).join("\n"));
    return { text: this.replies.shift() ?? "{}" };
  }
}

/** Isolates the app's workflow queue and starts a worker with fast retries. */
export function workflowRuntime(t: TestApp, o: WorkerOptions = {}) {
  configureWorkflows(t.ctx, { prefix: `t-wf-${randomBytes(4).toString("hex")}` });
  const gateway = new FakeGateway();
  const slack = new FakeSlack();
  setWorkflowDeps(t.ctx, { gateway, slack });
  const worker = startWorkflowWorker(t.ctx, { retryBaseMs: 40, leaseMs: 10_000, workerId: "test-worker", ...o });
  return { gateway, slack, worker };
}

export async function waitRun(t: TestApp, runId: string, statuses: string[], ms = 20_000): Promise<WorkflowRunDto & { steps: Record<string, { status: string; [k: string]: unknown }> }> {
  const end = Date.now() + ms;
  for (;;) {
    const [r] = await t.ctx.db.select().from(workflowRuns).where(eq(workflowRuns.id, runId));
    if (r && statuses.includes(r.status)) {
      const { runDto } = await import("../src/services/workflows/engine");
      return runDto(r) as never;
    }
    if (Date.now() > end) throw new Error(`run ${runId} stuck in ${r?.status}: ${JSON.stringify(r?.steps)}`);
    await new Promise((res) => setTimeout(res, 40));
  }
}

export const manualGraph = (nodes: Array<Record<string, unknown>>) => ({ nodes: [{ id: "trigger", type: "trigger", config: { kind: "manual" }, next: [nodes[0]!.id] }, ...nodes] });

/** Gateway that calls an HTTP server with an Idempotency-Key (the crash test's "external system"). */
export class HttpGateway implements ConnectorGateway {
  constructor(private base: string) {}
  handles(kind: "fetch" | "tool", name: string) { return kind === "tool" && name === "connected_api"; }
  async fetch(): Promise<{ data: unknown }> { throw new Error("no fetch"); }
  async call(r: { tool: string; args: Record<string, unknown>; idemKey: string }) {
    const res = await fetch(`${this.base}/call`, { method: "POST", headers: { "content-type": "application/json", "idempotency-key": r.idemKey }, body: JSON.stringify(r.args) });
    if (!res.ok) throw new StepError(`gateway ${res.status}`, { transient: res.status >= 500 });
    return { result: await res.json(), costCents: 1 };
  }
}

/** Waits until one step reaches a status (runs can be "waiting" on an earlier step first). */
export async function waitStep(t: TestApp, runId: string, nodeId: string, status: string, ms = 20_000) {
  const end = Date.now() + ms;
  for (;;) {
    const r = await waitRun(t, runId, ["queued", "running", "waiting", "succeeded", "failed", "cancelled"]);
    if (r.steps[nodeId]?.status === status) return r;
    if (Date.now() > end) throw new Error(`step ${nodeId} never reached ${status}: ${JSON.stringify(r.steps[nodeId])}`);
    await new Promise((res) => setTimeout(res, 40));
  }
}
