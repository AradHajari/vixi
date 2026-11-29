// Chat model for answers, gap drafts and conflict checks: Claude via LiteLLM (alias from KNOWLEDGE_CHAT_MODEL, default
// gemini-4-carbon). Injectable: tests use FakeLlm, which answers extractively from the sources in the prompt, so a
// leaked chunk would show up verbatim in the answer (the ACL red-team relies on that) and every prompt is recorded.
import { upstream } from "../../lib/errors";
import { terms } from "./embed";

export interface LlmMessage { role: "user" | "assistant"; content: string }
export interface LlmRequest { system: string; messages: LlmMessage[]; maxTokens?: number; temperature?: number; task: "answer" | "draft" | "conflict"; user?: string; orgId?: string }
export interface Llm { complete(req: LlmRequest): Promise<{ text: string }> }

export class LiteLLMChat implements Llm {
  constructor(private o: { baseUrl: string; apiKey: string; model: string; fetch: typeof fetch }) {}
  async complete(req: LlmRequest) {
    const res = await this.o.fetch(`${this.o.baseUrl.replace(/\/$/, "")}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${this.o.apiKey}` },
      body: JSON.stringify({
        model: this.o.model, max_tokens: req.maxTokens ?? 1200, temperature: req.temperature ?? 0,
        messages: [{ role: "system", content: req.system }, ...req.messages],
        ...(req.user ? { user: req.user } : {}), metadata: { feature: `knowledge.${req.task}`, orgId: req.orgId ?? null },
      }),
    });
    if (!res.ok) throw upstream(`Model returned ${res.status}`);
    const body = (await res.json()) as { choices?: Array<{ message?: { content?: string | Array<{ text?: string }> } }> };
    const c = body.choices?.[0]?.message?.content;
    const text = typeof c === "string" ? c : Array.isArray(c) ? c.map((p) => p.text ?? "").join("") : "";
    return { text };
  }
}

// ---- prompt source blocks (shared by answer.ts and FakeLlm)
export interface PromptSource { n: number; title: string; text: string; meta?: string }
const esc = (s: string) => s.replace(/"/g, "'").replace(/[<>]/g, "");
export const formatSources = (sources: PromptSource[]) =>
  sources.map((s) => `<source n="${s.n}" title="${esc(s.title)}"${s.meta ? ` meta="${esc(s.meta)}"` : ""}>\n${s.text.replace(/<\/source>/gi, "</ source>")}\n</source>`).join("\n\n");
export function parseSources(prompt: string): PromptSource[] {
  return [...prompt.matchAll(/<source n="(\d+)" title="([^"]*)"[^>]*>\n([\s\S]*?)\n<\/source>/g)].map((m) => ({ n: Number(m[1]), title: m[2]!, text: m[3]! }));
}

/** Deterministic stand-in for Claude. `calls` holds every request (tests assert what reached the model). */
export class FakeLlm implements Llm {
  readonly calls: LlmRequest[] = [];
  constructor(private handler?: (req: LlmRequest) => string | null | undefined) {}
  async complete(req: LlmRequest) {
    this.calls.push(req);
    const custom = this.handler?.(req);
    if (custom != null) return { text: custom };
    const prompt = req.messages.map((m) => m.content).join("\n");
    const sources = parseSources(prompt);
    if (req.task === "conflict") {
      const nums = sources.map((s) => (s.text.match(/\d[\d.,:/-]*/g) ?? []).sort().join(","));
      const conflict = sources.length === 2 && nums[0] !== nums[1];
      return { text: JSON.stringify({ conflict, summary: conflict ? `"${sources[0]!.title}" and "${sources[1]!.title}" give different figures.` : "" }) };
    }
    const q = /<question>([\s\S]*?)<\/question>/.exec(prompt)?.[1] ?? prompt;
    const qt = new Set(terms(q));
    const scored = sources.map((s) => ({ s, hits: terms(s.text + " " + s.title).filter((t) => qt.has(t)).length })).sort((a, b) => b.hits - a.hits);
    const best = scored[0];
    if (!best || best.hits === 0) return { text: "I couldn't find this in the sources.\nCONFIDENCE: 0.1" };
    const first = (t: string) => (t.match(/[^.!?\n]+[.!?]?/)?.[0] ?? t).trim().replace(/[.!?]?$/, "");
    if (req.task === "draft") {
      return { text: `## ${q.trim()}\n\n${scored.filter((x) => x.hits).map((x) => `${first(x.s.text)} [${x.s.n}].`).join("\n\n")}\nCONFIDENCE: 0.6` };
    }
    return { text: `${first(best.s.text)} [${best.s.n}].\nCONFIDENCE: ${best.hits >= 2 ? "0.9" : "0.4"}` };
  }
}
