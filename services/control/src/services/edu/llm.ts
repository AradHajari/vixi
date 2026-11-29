// Model access for education: chat (OpenAI-compatible /chat/completions on LiteLLM with the user's virtual key),
// embeddings, and the short-answer judge. All three are interfaces so tests inject fakes.
import { PLAN_RANK, type QuizQuestion } from "@hermes/protocol";
import type { Ctx } from "../../context";
import { sha256 } from "../../lib/crypto";
import { HttpError, notConfigured, upstream } from "../../lib/errors";
import { ensureModelKey } from "../litellm";
import { modelGrant, type ModelGrant } from "../plan";
import { normalizeText } from "./check";
import { redisKey } from "../../lib/redis";

export type ContentPart = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };
export interface ChatMessage { role: "system" | "user" | "assistant"; content: string | ContentPart[] }
export interface ChatRequest {
  model: string; messages: ChatMessage[]; json?: boolean; maxTokens?: number; timeoutMs?: number; /** LiteLLM spend tag (default "edu"). */ feature?: string;
  /**
   * "off": no extended thinking (Anthropic `thinking: {type: "disabled"}`). For small structured replies on a Haiku-class
   * model: Claude Haiku 5.5 thinks by default and spends a small `maxTokens` on thinking, leaving an empty reply
   * (QA-OTHER-4: every starters call came back with 600 completion tokens and no text). Sonnet / Opus 5.5 refuse
   * "disabled" (400), so it is sent only when the model id is a Haiku one: an env swap of STARTERS_MODEL /
   * EDU_JUDGE_MODEL / AUTOMATION_SMART_MODEL to Sonnet or Opus keeps working. Omitted: the model's default.
   */
  thinking?: "off";
}
/** One completion as text, billed to `userId`'s virtual key. */
export interface ChatModel { chat(userId: string, req: ChatRequest): Promise<string> }
export interface Embedder { readonly dims: number; embed(userId: string, texts: string[], kind?: "document" | "query"): Promise<number[][]> }
export interface JudgeResult { correct: boolean; score: number; feedback: string }
/** Short-answer judge: `score` is 0..1 of the question's points. */
export interface Judge { judge(userId: string, q: QuizQuestion, response: string): Promise<JudgeResult> }

type Base = Omit<Ctx, "orchestrator" | "processor" | "billing" | "edu">;

async function userKey(ctx: Base, userId: string): Promise<{ base: string; key: string }> {
  // Dev/eval override (env.ts refuses it in production): one fixed key for every user.
  if (ctx.env.EDU_DEV_MODEL_KEY && ctx.env.EDU_DEV_MODEL_PROXY_URL) return { base: ctx.env.EDU_DEV_MODEL_PROXY_URL.replace(/\/$/, ""), key: ctx.env.EDU_DEV_MODEL_KEY };
  const base = ctx.env.MODEL_PROXY_URL?.replace(/\/$/, "");
  if (!base) throw notConfigured("Model proxy is not configured");
  const key = await ensureModelKey(ctx, userId);
  if (!key) throw notConfigured("No model key for this user");
  return { base, key };
}

/** Flash-class models (gemini-3.x-flash, hydrogen) accept thinkingBudget 0 (measured 2026-11-23: 0 thought tokens); gemini-4 carbon/neon always think and 400 or ignore it. */
export const thinkingCanBeDisabled = (model: string): boolean => /hydrogen|gemini-3\.\d+-flash/i.test(model);

export class LiteLlmChat implements ChatModel {
  constructor(private ctx: Base) {}
  async chat(userId: string, req: ChatRequest): Promise<string> {
    const { base, key } = await userKey(this.ctx, userId);
    const ac = new AbortController();
    const t0 = Date.now();
    const timer = setTimeout(() => ac.abort(), req.timeoutMs ?? 120_000);
    try {
      const res = await this.ctx.fetch(`${base}/chat/completions`, {
        method: "POST", signal: ac.signal,
        headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
        body: JSON.stringify({
          model: req.model, messages: req.messages, max_tokens: req.maxTokens ?? 1500, temperature: 0,
          ...(req.json ? { response_format: { type: "json_object" } } : {}),
          ...(req.thinking === "off" && thinkingCanBeDisabled(req.model) ? { thinking: { type: "disabled" } } : {}),
          metadata: { feature: req.feature ?? "edu" },
        }),
      });
      if (!res.ok) throw upstream(`model returned ${res.status}`);
      const body = (await res.json()) as { choices?: { message?: { content?: string } }[]; usage?: { prompt_tokens?: number; completion_tokens?: number } };
      // Usage per call (LiteLLM puts the computed cost in a response header); no prompt or reply text is logged.
      const cost = Number(res.headers.get("x-litellm-response-cost"));
      this.ctx.log.info({ userId, model: req.model, ms: Date.now() - t0, promptTokens: body.usage?.prompt_tokens, completionTokens: body.usage?.completion_tokens, costUsd: Number.isFinite(cost) ? cost : undefined }, "edu model call");
      return body.choices?.[0]?.message?.content ?? "";
    } finally {
      clearTimeout(timer);
    }
  }
}

export class LiteLlmEmbedder implements Embedder {
  readonly dims = 1024;
  constructor(private ctx: Base, private model: string) {}
  async embed(userId: string, texts: string[]): Promise<number[][]> {
    if (!texts.length) return [];
    const { base, key } = await userKey(this.ctx, userId);
    const res = await this.ctx.fetch(`${base}/embeddings`, {
      method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify({ model: this.model, input: texts, dimensions: this.dims }),
    });
    if (!res.ok) throw upstream(`embeddings returned ${res.status}`);
    const body = (await res.json()) as { data?: { embedding: number[]; index: number }[] };
    return (body.data ?? []).sort((a, b) => a.index - b.index).map((d) => d.embedding);
  }
}

/**
 * Study-set embeddings through the enterprise knowledge embedder (services/knowledge/embed.ts: LiteLLM alias `embed`,
 * gemini-embedding-2 1024-d; FakeEmbedder offline and in tests), so study chunks and class spaces share one vector space.
 */
export class KnowledgeEmbedderAdapter implements Embedder {
  readonly dims = 1024;
  constructor(private get: () => { readonly dims: number; embed(texts: string[], kind?: "document" | "query"): Promise<number[][]> }) {}
  async embed(_userId: string, texts: string[], kind: "document" | "query" = "document"): Promise<number[][]> {
    return texts.length ? this.get().embed(texts, kind) : [];
  }
}

export const GRADING_UPGRADE_MESSAGE = "Grading student work with Vixi is on Plus and Pro. Upgrade to grade this batch; you can still review, grade by hand and export for free.";

/**
 * The vision model AI grading (and name-box reading) uses for this teacher, or 403 upgrade_required. Grading is billed
 * to the teacher's per-user key, whose `models` are the plan's (packages/protocol billing.ts): Pro → EDU_GRADER_MODEL,
 * Plus → EDU_GRADER_FALLBACK_MODEL, below EDU_GRADING_MIN_PLAN → refused before any work is queued.
 * The dev/eval override key (never in production) has every model, so it keeps EDU_GRADER_MODEL.
 */
export async function gradingModel(ctx: Base, userId: string): Promise<string> {
  const env = ctx.env;
  if (env.EDU_DEV_MODEL_KEY && env.EDU_DEV_MODEL_PROXY_URL) return env.EDU_GRADER_MODEL;
  // The key carries the user's model grant: their personal plan's models, or an org plan's while they hold a paid
  // org seat (a Team seat has no Opus even with personal Pro), so the model must come from the same grant.
  const grant: ModelGrant = await modelGrant(ctx.db, userId, ctx.clock.now());
  const plan = grant.orgId ? null : (grant.id as keyof typeof PLAN_RANK);
  if (plan && PLAN_RANK[plan] < PLAN_RANK[env.EDU_GRADING_MIN_PLAN]) throw new HttpError(403, "upgrade_required", GRADING_UPGRADE_MESSAGE);
  const allowed = grant.models.allowed;
  return [env.EDU_GRADER_MODEL, env.EDU_GRADER_FALLBACK_MODEL].find((m) => allowed.includes(m)) ?? grant.models.default;
}

/** Whether this teacher can start AI grading (the agent's context `features.aiGrading`; the web hides nothing). */
export async function canGrade(ctx: Base, userId: string): Promise<boolean> {
  return gradingModel(ctx, userId).then(() => true, () => false);
}

/** Parses a model's JSON reply, tolerating ```json fences and prose around the object. */
export function parseJsonReply(s: string): unknown {
  const m = /\{[\s\S]*\}/.exec(s.replace(/```(?:json)?/g, ""));
  if (!m) throw new Error("no JSON object in reply");
  return JSON.parse(m[0]);
}

/** LiteLLM judge with a Redis cache keyed by question + normalized answer. */
export class LlmJudge implements Judge {
  constructor(private ctx: Base, private chatModel: ChatModel) {}
  async judge(userId: string, q: QuizQuestion, response: string): Promise<JudgeResult> {
    const norm = normalizeText(response);
    const cacheKey = redisKey("edu", "judge", sha256(JSON.stringify([q.id, q.prompt_md, q.expected_md, q.rubric_md, norm])));
    const hit = await this.ctx.redis.get(cacheKey).catch(() => null);
    if (hit) return JSON.parse(hit) as JudgeResult;
    const text = await this.chatModel.chat(userId, {
      // Thinking off: Haiku 5.5 otherwise spends the budget thinking (300 tokens "cut replies mid-JSON" in the L6 eval).
      model: this.ctx.env.EDU_JUDGE_MODEL, json: true, thinking: "off", maxTokens: 600, timeoutMs: this.ctx.env.EDU_JUDGE_TIMEOUT_MS,
      messages: [
        { role: "system", content: "You grade one short answer against the expected answer and rubric. Be fair to paraphrases and minor spelling errors. Use the rubric's partial credit levels (e.g. 0.5) when it defines them. Reply with JSON only, no prose before or after: {\"correct\": boolean, \"score\": number 0..1, \"feedback\": string (at most 35 words, addressed to the student)}." },
        { role: "user", content: `Question:\n${q.prompt_md}\n\nExpected answer:\n${q.expected_md ?? String(q.answer ?? "")}\n\nRubric:\n${q.rubric_md ?? "(none)"}\n\nStudent answer:\n${response}` },
      ],
    });
    const j = parseJsonReply(text) as Partial<JudgeResult>;
    const score = Math.min(1, Math.max(0, Number(j.score ?? (j.correct ? 1 : 0)) || 0));
    const out: JudgeResult = { correct: j.correct === true || score >= 0.999, score, feedback: String(j.feedback ?? "").slice(0, 1000) };
    await this.ctx.redis.set(cacheKey, JSON.stringify(out), "EX", 30 * 86_400).catch(() => {});
    return out;
  }
}
