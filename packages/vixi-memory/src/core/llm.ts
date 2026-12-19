/**
 * Optional language model for the judgment calls heuristics cannot make. Memory never depends on
 * one: every caller bounds the call, parses the reply defensively and skips on any failure.
 */
export interface LlmAdapter {
  /** One-shot completion. The prompt asks for JSON; callers parse defensively and fall back to heuristics on any failure. */
  readonly complete: (
    prompt: string,
    options?: { readonly signal?: AbortSignal },
  ) => Promise<string>;
}

/**
 * Asks for a JSON object. Undefined on timeout, a thrown or rejected call, or a reply with no
 * parseable object; models often wrap JSON in prose or code fences, so the outermost braces win.
 */
export const askJson = async (
  llm: LlmAdapter,
  prompt: string,
  timeoutMs: number,
): Promise<Record<string, unknown> | undefined> => {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(undefined);
    }, timeoutMs);
  });
  try {
    const reply = await Promise.race([
      llm.complete(prompt, { signal: controller.signal }),
      timeout,
    ]);
    if (typeof reply !== "string") return undefined;
    const start = reply.indexOf("{");
    const end = reply.lastIndexOf("}");
    if (start < 0 || end <= start) return undefined;
    const parsed: unknown = JSON.parse(reply.slice(start, end + 1));
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
};

/** 1-based item numbers from a reply field; undefined unless it is a list of integers within `count`. */
export const pickedNumbers = (value: unknown, count: number): ReadonlySet<number> | undefined =>
  Array.isArray(value) &&
  value.every(
    (entry) => typeof entry === "number" && Number.isInteger(entry) && entry >= 1 && entry <= count,
  )
    ? new Set(value as ReadonlyArray<number>)
    : undefined;
