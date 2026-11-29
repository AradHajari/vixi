// Self-hosted model providers. The instances and control ask the model proxy (LiteLLM) for a fixed set of names; here one
// configured provider is put behind all of them, through LiteLLM's admin API (STORE_MODEL_IN_DB=True). The names live only
// in LiteLLM's database, never also in its config file: it would load-balance between the two, keyless entries included.
// Keys come from control's env or from the owner's settings (sealed), and are never returned or logged.
import { createHash } from "node:crypto";
import { LlmProvider, type LlmProviderInput, type LlmProviderStatus } from "@hermes/protocol";
import type { Ctx } from "../context";
import type { Env } from "../env";
import { hmac, open, seal } from "../lib/crypto";
import { upstream } from "../lib/errors";
import { fieldInvalid } from "../lib/validate";

/** One provider as stored. `sealed` (the key) and `baseUrl` go together: a saved address never gets the env key. */
export interface StoredLlm { sealed?: string; baseUrl?: string; model?: string }
/** `chatProvider` = the one saved last, which answers chat; null = the first one configured through env. */
export interface LlmState { providers: Partial<Record<LlmProvider, StoredLlm>>; chatProvider: LlmProvider | null }
interface Resolved { provider: LlmProvider; source: "env" | "settings"; apiKey?: string; baseUrl?: string; model?: string }

/** The proxy names that answer chat, with the thinking level each pins (null = the client decides). */
export const CHAT_ALIASES: Readonly<Record<string, "low" | "medium" | "high" | null>> = {
  "gemini-3.8-flash": null, "gemini-4-neon": null, "gemini-4-neon-low": "low", "gemini-4-neon-medium": "medium",
  "gemini-4-neon-high": "high", "gemini-4-carbon": null, "gemini-4-hydrogen": null,
};
export const EMBED_ALIAS = "embed";
export const IMAGE_ALIAS = "gemini-nano-banana-2.1";
/** control's vector columns and the instance's memory index. */
const EMBED_DIMENSIONS = 1024;

interface ProviderDef {
  prefix: string;
  /** Chat model when none is named. Ollama has none: it serves whatever the server has pulled. */
  model?: string;
  embed?: string; image?: string;
  /** Whether reasoning_effort may be pinned for every model this provider serves. */
  effort: boolean;
  env: (e: Env) => { apiKey?: string; baseUrl?: string; model?: string };
}
export const PROVIDERS: Readonly<Record<LlmProvider, ProviderDef>> = {
  openai: { prefix: "openai/", model: "gpt-5.6", embed: "text-embedding-3-small", image: "gpt-image-2", effort: false, env: (e) => ({ apiKey: e.OPENAI_API_KEY, model: e.OPENAI_MODEL }) },
  anthropic: { prefix: "anthropic/", model: "claude-opus-5-5", effort: false, env: (e) => ({ apiKey: e.ANTHROPIC_API_KEY, model: e.ANTHROPIC_MODEL }) },
  gemini: { prefix: "gemini/", model: "gemini-3.8-flash", embed: "gemini-embedding-2", image: "gemini-nano-banana-2.1", effort: true, env: (e) => ({ apiKey: e.GEMINI_API_KEY, model: e.GEMINI_MODEL }) },
  openrouter: { prefix: "openrouter/", model: "anthropic/claude-opus-5.5", effort: false, env: (e) => ({ apiKey: e.OPENROUTER_API_KEY, model: e.OPENROUTER_MODEL }) },
  ollama: { prefix: "ollama_chat/", effort: false, env: (e) => ({ baseUrl: e.OLLAMA_BASE_URL, model: e.OLLAMA_MODEL }) },
};

const llmKey = (env: Pick<Env, "VAULT_MASTER_KEY">) => createHash("sha256").update(Buffer.from(env.VAULT_MASTER_KEY, "base64")).update("vixi:self-hosted-llm:v1").digest();
const aad = (p: LlmProvider) => `self-hosted-llm:${p}`;
type HasEnv = Pick<Ctx, "env">;

/** What this provider would be called with, or null when it isn't configured. */
function resolve(ctx: HasEnv, s: LlmState, provider: LlmProvider): Resolved | null {
  const st = s.providers[provider];
  const e = PROVIDERS[provider].env(ctx.env);
  const own = !!(st?.sealed || st?.baseUrl);
  const r: Resolved = own
    ? { provider, source: "settings", apiKey: st!.sealed ? open(llmKey(ctx.env), st!.sealed, aad(provider)).toString() : undefined, baseUrl: st!.baseUrl, model: st!.model }
    : { provider, source: st?.model ? "settings" : "env", ...e, ...(st?.model ? { model: st.model } : {}) };
  r.model ??= PROVIDERS[provider].model;
  const usable = provider === "ollama" ? r.baseUrl && r.model : r.apiKey;
  return usable ? r : null;
}

export function llmStatus(ctx: HasEnv, s: LlmState): LlmProviderStatus[] {
  return LlmProvider.options.map((provider) => {
    const r = resolve(ctx, s, provider);
    if (!r) return { provider, configured: false, source: s.providers[provider] ? "settings" : "env" };
    return { provider, configured: true, source: r.source, ...(r.baseUrl ? { baseUrl: r.baseUrl } : {}), ...(r.model ? { model: r.model } : {}) };
  });
}

/** The state after the owner saves a provider, which then answers chat. Rejects one that could not work. */
export function mergeLlm(ctx: HasEnv, s: LlmState, b: LlmProviderInput): LlmState {
  const prev = s.providers[b.provider] ?? {};
  const before = resolve(ctx, s, b.provider);
  if (b.baseUrl !== undefined && b.baseUrl !== before?.baseUrl && before?.apiKey && !b.apiKey) {
    // The key was given for the address it was saved with; sending it to another one would disclose it.
    throw fieldInvalid("llm.apiKey", "Enter the API key again to change the address");
  }
  const next: StoredLlm = { ...prev };
  if (b.baseUrl !== undefined && (b.apiKey || b.baseUrl !== before?.baseUrl || prev.baseUrl)) next.baseUrl = b.baseUrl;
  if (b.model !== undefined) next.model = b.model;
  // A new key with no address means the provider's own, not the address an older key was for. Ollama keeps its address
  // (that is what makes it a provider), so the key joins it.
  if (b.apiKey) {
    next.sealed = seal(llmKey(ctx.env), Buffer.from(b.apiKey), aad(b.provider));
    if (b.baseUrl === undefined) {
      if (b.provider === "ollama" && before?.baseUrl) next.baseUrl = before.baseUrl;
      else delete next.baseUrl;
    }
  }
  if ((next.sealed || next.baseUrl) && !next.model && before?.model) next.model = before.model;
  const state: LlmState = { providers: { ...s.providers, [b.provider]: next }, chatProvider: b.provider };
  if (!resolve(ctx, state, b.provider)) {
    if (b.provider === "ollama") throw fieldInvalid(next.baseUrl || ctx.env.OLLAMA_BASE_URL ? "llm.model" : "llm.baseUrl", "Required for Ollama and other local servers");
    throw fieldInvalid("llm.apiKey", "Required");
  }
  return state;
}

interface Deployment { model_name: string; litellm_params: Record<string, unknown>; model_info: Record<string, unknown> & { id: string; vixi_rev?: string } }
const ID_PREFIX = "vixi-sh-";

/** The LiteLLM entries for this state: every chat name on the chat provider, plus embeddings and images where one can. */
export function deployments(ctx: HasEnv, s: LlmState): Deployment[] {
  const ready = LlmProvider.options.map((p) => resolve(ctx, s, p)).filter((r): r is Resolved => !!r);
  const chat = ready.find((r) => r.provider === s.chatProvider) ?? ready[0];
  if (!chat) return [];
  const out: Deployment[] = [];
  const add = (name: string, r: Resolved, model: string, extra: Record<string, unknown>, info: Record<string, unknown> = {}) => {
    const litellm_params = {
      model: model, ...(r.apiKey ? { api_key: r.apiKey } : {}), ...(r.baseUrl ? { api_base: r.baseUrl } : {}), ...extra,
    };
    // Keyed, so the revision kept in LiteLLM says nothing about the API key in it.
    const vixi_rev = hmac(ctx.env.VAULT_MASTER_KEY, `llm-rev:${JSON.stringify([name, litellm_params, info])}`).slice(0, 32);
    out.push({ model_name: name, litellm_params, model_info: { id: ID_PREFIX + name, ...info, vixi_rev } });
  };
  const def = PROVIDERS[chat.provider];
  for (const [name, effort] of Object.entries(CHAT_ALIASES)) {
    add(name, chat, def.prefix + chat.model!, { ...(effort && def.effort ? { reasoning_effort: effort } : {}), stream_timeout: 150, timeout: 300 });
  }
  // A custom address may be any server, so nothing but its named chat model can be assumed to exist there.
  const able = (k: "embed" | "image") => [chat, ...ready].find((r) => !r.baseUrl && PROVIDERS[r.provider][k]);
  const embed = able("embed"), image = able("image");
  if (embed) add(EMBED_ALIAS, embed, PROVIDERS[embed.provider].prefix + PROVIDERS[embed.provider].embed!, { dimensions: EMBED_DIMENSIONS }, { mode: "embedding" });
  if (image) add(IMAGE_ALIAS, image, PROVIDERS[image.provider].prefix + PROVIDERS[image.provider].image!, {}, { mode: "image_generation" });
  return out;
}

/** Makes LiteLLM's entries match: unchanged ones stay, so a control restart interrupts nothing. Safe to repeat. */
export async function applyLlm(ctx: Pick<Ctx, "env" | "fetch" | "log">, s: LlmState): Promise<void> {
  const base = ctx.env.MODEL_PROXY_URL?.replace(/\/$/, "");
  if (!base) return;
  // Only the status is reported: an error body from LiteLLM can quote the request, key included.
  const call = async (method: "GET" | "POST", path: string, body?: unknown) => {
    const r = await ctx.fetch(`${base}${path}`, {
      method, headers: { "content-type": "application/json", authorization: `Bearer ${ctx.env.LITELLM_MASTER_KEY ?? ""}` },
      ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(20_000),
    }).catch(() => null);
    if (!r?.ok) throw upstream(`Saved, but the model server didn't accept it (${path}: ${r?.status ?? "no answer"}). Vixi tries again when the server restarts.`);
    return r;
  };
  const want = deployments(ctx, s);
  const info = (await (await call("GET", "/model/info")).json()) as { data?: Array<{ model_info?: { id?: string; vixi_rev?: string } }> };
  const have = new Map((info.data ?? []).flatMap((m) => (m.model_info?.id?.startsWith(ID_PREFIX) ? [[m.model_info.id, m.model_info.vixi_rev] as const] : [])));
  let changed = 0;
  for (const d of want) {
    const id = d.model_info.id;
    const had = have.has(id);
    const same = had && have.get(id) === d.model_info.vixi_rev;
    have.delete(id);
    if (same) continue;
    if (had) await call("POST", "/model/delete", { id });
    await call("POST", "/model/new", d);
    changed++;
  }
  for (const id of have.keys()) { await call("POST", "/model/delete", { id }); changed++; }
  if (changed) ctx.log.info({ models: want.length, changed }, "model providers applied");
}
