// The AI providers a self-hosted server can use (setup wizard and owner settings). Product names are not translated.
import type { LlmProvider, LlmProviderInput } from "@hermes/protocol";

export const LLM_PROVIDERS: ReadonlyArray<{ id: LlmProvider; name: string }> = [
  { id: "openai", name: "OpenAI" },
  { id: "anthropic", name: "Anthropic" },
  { id: "gemini", name: "Google Gemini" },
  { id: "openrouter", name: "OpenRouter" },
  { id: "ollama", name: "Ollama" },
];
export const providerName = (id: LlmProvider): string => LLM_PROVIDERS.find((p) => p.id === id)?.name ?? id;
/** Ollama runs on an address, the others with a key. */
export const usesUrl = (id: LlmProvider): boolean => id === "ollama";

export interface LlmDraft { provider: LlmProvider; secret: string; model: string }
/** What to send, or which field is missing. */
export function llmInput(d: LlmDraft): LlmProviderInput | "needKey" | "needUrl" {
  const value = d.secret.trim();
  const model = d.model.trim() ? { model: d.model.trim() } : {};
  if (!usesUrl(d.provider)) return value ? { provider: d.provider, apiKey: value, ...model } : "needKey";
  return /^https?:\/\/[^\s/]+/i.test(value) ? { provider: d.provider, baseUrl: value, ...model } : "needUrl";
}
