// Workflow engine dependencies, attached to the app context without widening Ctx (like the knowledge service).
// Everything external is an interface so tests inject fakes and later branches plug in the real thing:
// - `knowledge`: CONTRACT §2 search/answer, by default the real services/knowledge (verified answers first, gaps);
// - `llm`: Claude via LiteLLM for compile;
// - `gateway`: server-side connector calls (fetch/tool nodes): `HttpConnectorGateway` (gateway.ts) serves an allowlist
//   of ops with the org's or the owner's token. Sources/tools it doesn't handle (or can't, no token) run on the
//   workflow's teammate, or the owner's own Vixi, as an agent task (that instance holds the connection and applies
//   its own policy hook);
// - `slack`: Slack delivery for notify steps (the Slack app's slackSender, E3.1);
// - `blobs`: evidence + files: the knowledge service's blob store (ControlBlobAdapter over ctx.blobs: fs in dev, R2 in production).
import type { StepErrorCode } from "@hermes/protocol";
import type { Ctx } from "../../context";
import { notConfigured, upstream } from "../../lib/errors";
import { kdeps, type BlobStore } from "../knowledge";
import { slackSender } from "../../integrations/slack/notify";
import { dbTokenSource, HttpConnectorGateway } from "./gateway";
import { realKnowledge } from "./knowledge-adapter";

export type { BlobStore };

export interface LlmMessage { role: "user" | "assistant"; content: string }
export interface WorkflowLlmRequest { system: string; messages: LlmMessage[]; maxTokens?: number; temperature?: number; task: "compile"; orgId?: string; user?: string }
export interface WorkflowLlm { complete(req: WorkflowLlmRequest): Promise<{ text: string; costCents?: number }> }

export interface KnowledgeCitation { n?: number; title: string; url?: string | null; documentId?: string | null; spaceId?: string | null }
/** CONTRACT §2 `POST /knowledge/answer` result (plus the Space the best citation came from). */
export interface KnowledgeAnswer {
  answer_md: string; citations: KnowledgeCitation[]; confidence: number; verifiedAnswerId?: string | null;
  restrictedHints?: Array<{ ownerName: string; ownerId: string; documentId: string }>; gapId?: string | null; spaceId?: string | null;
}
export interface KnowledgeSearchResult { chunkId?: string | number; documentId: string; title: string; url?: string | null; snippet: string; space?: unknown; owner?: unknown; updatedAt?: string | null; classification?: string; score?: number }
export interface KnowledgeAsk { orgId: string; userId: string; question: string; spaceIds?: string[]; channel?: string; onBehalfOf?: string | null }
export interface KnowledgeService {
  answer(q: KnowledgeAsk): Promise<KnowledgeAnswer>;
  search(q: { orgId: string; userId: string; query: string; spaceIds?: string[]; limit?: number; onBehalfOf?: string | null }): Promise<{ results: KnowledgeSearchResult[] }>;
  /** A verified answer that matches the question (preferred over a generated one), or null. */
  verifiedAnswer?(q: KnowledgeAsk): Promise<KnowledgeAnswer | null>;
  /** Files a gap (CONTRACT §1.2 `gaps`). Without it the engine writes `gaps` directly when that table exists. */
  openGap?(g: { orgId: string; spaceId: string | null; question: string; askedBy: string; assignee: string | null; gapId?: string | null }): Promise<{ id: string }>;
}

export interface GatewayRequest { orgId: string; principalId: string; ownerId: string; agentId: string | null; idemKey: string }
export interface ConnectorGateway {
  /** Whether this gateway serves a fetch source / tool server-side (`args`: a connected_api step's provider/action). */
  handles(kind: "fetch" | "tool", name: string, args?: Record<string, unknown>): boolean;
  /** The risk.json tool policy evaluates for a handled op (e.g. `gmail.send`); default: the step's own tool. */
  riskTool?(kind: "fetch" | "tool", name: string, args?: Record<string, unknown>): string | null;
  /** Why a handled op can never run here (e.g. no OAuth app), checked before policy so nobody approves a dead end. */
  unavailable?(kind: "fetch" | "tool", name: string, args?: Record<string, unknown>): string | null;
  fetch(r: GatewayRequest & { source: string; config: Record<string, unknown> }): Promise<{ data: unknown; costCents?: number }>;
  /** Side effects: the gateway must pass `idemKey` on (Idempotency-Key) so a retried call happens once. */
  call(r: GatewayRequest & { tool: string; args: Record<string, unknown> }): Promise<{ result: unknown; costCents?: number }>;
}
export interface SlackSender { post(m: { orgId: string; channel: string; threadTs?: string | null; text: string; idemKey: string }): Promise<{ ts?: string }> }

/** Errors a gateway/sender throws: `transient` ones are retried (max 3), `fault` decides billing. */
export class StepError extends Error {
  constructor(message: string, public o: { transient?: boolean; fault?: "our" | "their"; code?: StepErrorCode; detail?: string } = {}) { super(message); }
}
/** A gateway op can't run server-side right now (no token / not connected): the engine delivers the step instead. */
export class GatewayFallback extends StepError {
  constructor(message: string) { super(message, { fault: "their" }); }
}

export interface WorkflowDeps {
  llm: WorkflowLlm | null;
  knowledge: KnowledgeService;
  gateway: ConnectorGateway;
  slack: SlackSender | null;
  blobs: BlobStore;
}

export class LiteLLMWorkflowLlm implements WorkflowLlm {
  constructor(private o: { baseUrl: string; apiKey: string; model: string; fetch: typeof fetch }) {}
  async complete(req: WorkflowLlmRequest) {
    const res = await this.o.fetch(`${this.o.baseUrl.replace(/\/$/, "")}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${this.o.apiKey}` },
      body: JSON.stringify({
        model: this.o.model, max_tokens: req.maxTokens ?? 3000, temperature: req.temperature ?? 0,
        messages: [{ role: "system", content: req.system }, ...req.messages],
        ...(req.user ? { user: req.user } : {}), metadata: { feature: `workflows.${req.task}`, orgId: req.orgId ?? null },
      }),
    });
    if (!res.ok) throw upstream(`Model returned ${res.status}`);
    const body = (await res.json()) as { choices?: Array<{ message?: { content?: string | Array<{ text?: string }> } }>; usage?: { cost?: number } };
    const c = body.choices?.[0]?.message?.content;
    return { text: typeof c === "string" ? c : Array.isArray(c) ? c.map((p) => p.text ?? "").join("") : "" };
  }
}

/** For orgs/tests without knowledge: every call is "not configured" (steps fail as their fault, not billed as ours). */
export const unavailableKnowledge: KnowledgeService = {
  async answer() { throw notConfigured("Company knowledge isn't set up for this organization yet."); },
  async search() { throw notConfigured("Company knowledge isn't set up for this organization yet."); },
};

/** No server-side connectors yet: fetch/tool steps run on the workflow's teammate (see engine `viaAgent`). */
export const agentOnlyGateway: ConnectorGateway = {
  handles: () => false,
  async fetch(r) { throw new StepError(`No server-side connector for ${r.source}`, { fault: "their" }); },
  async call(r) { throw new StepError(`No server-side connector for ${r.tool}`, { fault: "their" }); },
};

const registry = new WeakMap<object, WorkflowDeps>();

export function defaultWorkflowDeps(ctx: Ctx): WorkflowDeps {
  const llm = ctx.env.MODEL_PROXY_URL && ctx.env.LITELLM_MASTER_KEY
    ? new LiteLLMWorkflowLlm({ baseUrl: ctx.env.MODEL_PROXY_URL, apiKey: ctx.env.LITELLM_MASTER_KEY, model: ctx.env.WORKFLOW_MODEL, fetch: ctx.fetch })
    : null;
  return { llm, knowledge: realKnowledge(ctx), gateway: new HttpConnectorGateway({ fetch: ctx.fetch, tokens: dbTokenSource(ctx) }), slack: slackSender(ctx), blobs: kdeps(ctx).blobs };
}

/** Replaces some or all deps (tests; the knowledge/Slack branches at merge). */
export function setWorkflowDeps(ctx: Ctx, deps: Partial<WorkflowDeps>) { registry.set(ctx, { ...wdeps(ctx), ...deps }); }
export function wdeps(ctx: Ctx): WorkflowDeps {
  let d = registry.get(ctx);
  if (!d) { d = defaultWorkflowDeps(ctx); registry.set(ctx, d); }
  return d;
}
