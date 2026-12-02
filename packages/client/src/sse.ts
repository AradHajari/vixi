// Minimal SSE parser for fetch() response bodies (works with browser fetch and expo/fetch streams).
export interface SseEvent { event: string; data: string; id?: string }

export function createSseParser(onEvent: (e: SseEvent) => void) {
  let buf = "";
  let event = "message";
  let data: string[] = [];
  let id: string | undefined;
  const dispatch = () => {
    if (data.length) onEvent({ event, data: data.join("\n"), id });
    event = "message";
    data = [];
    id = undefined;
  };
  return {
    push(chunk: string) {
      buf += chunk;
      let nl: number;
      while ((nl = buf.search(/\r?\n/)) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(buf[nl] === "\r" ? nl + 2 : nl + 1);
        if (line === "") dispatch();
        else if (line.startsWith(":")) continue;
        else {
          const i = line.indexOf(":");
          const field = i < 0 ? line : line.slice(0, i);
          const value = i < 0 ? "" : line.slice(i + 1).replace(/^ /, "");
          if (field === "event") event = value;
          else if (field === "data") data.push(value);
          else if (field === "id") id = value;
        }
      }
    },
    /** The stream ended: an event without its closing blank line was cut off (SSE drops it; its id must not count). */
    end() {
      buf = "";
      event = "message";
      data = [];
      id = undefined;
    },
  };
}

/**
 * Reads an SSE body to its end. `onActivity` runs for every chunk of bytes (events, and the server's `: keepalive`
 * comments, which never reach `onEvent`): a liveness watchdog feeds on it. An aborted `signal` cancels the read, so a
 * body that is not tied to the fetch's own signal (React Native streams, tests) cannot hang.
 */
export async function readSse(res: Response, onEvent: (e: SseEvent) => void, signal?: AbortSignal, onActivity?: () => void): Promise<void> {
  const parser = createSseParser(onEvent);
  const body = res.body as ReadableStream<Uint8Array> | null;
  if (!body || typeof body.getReader !== "function") {
    parser.push(await res.text());
    onActivity?.();
    parser.end();
    return;
  }
  const reader = body.getReader();
  const dec = new TextDecoder();
  const cancel = () => { void reader.cancel().catch(() => undefined); };
  if (signal?.aborted) cancel(); else signal?.addEventListener("abort", cancel, { once: true });
  try {
    for (;;) {
      if (signal?.aborted) break;
      const { done, value } = await reader.read();
      if (done) break;
      onActivity?.();
      parser.push(dec.decode(value, { stream: true }));
    }
  } finally {
    signal?.removeEventListener("abort", cancel);
    parser.end();
    try { reader.releaseLock(); } catch { /* ignore */ }
  }
}
