// BE-08: Default bounded timeout wrapper for outbound fetch() calls in services/control.
// Node's Undici fetch defaults to 300s headers/body timeouts and no overall deadline; wrapping `ctx.fetch`
// ensures stalled third-party endpoints cannot pin request handlers or BullMQ worker slots indefinitely.
// Callers with their own `init.signal` (e.g., streaming SSE or shorter/longer explicit deadlines) are preserved.

export const DEFAULT_FETCH_TIMEOUT_MS = 30_000;

export function withDefaultTimeout(
  baseFetch: typeof fetch,
  defaultTimeoutMs = DEFAULT_FETCH_TIMEOUT_MS,
): typeof fetch {
  return ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    if (init?.signal) return baseFetch(input, init);
    return baseFetch(input, { ...init, signal: AbortSignal.timeout(defaultTimeoutMs) });
  }) as typeof fetch;
}
