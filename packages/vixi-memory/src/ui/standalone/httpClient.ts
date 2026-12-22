import type { MemoryClient } from "../client.ts";
import { COOKIE_SESSION } from "./token.ts";

export const TOKEN_HEADER = "x-memory-token";
export const CSRF_HEADER = "x-memory-csrf";

const MAX_BACKOFF_MS = 30_000;

export interface HttpClientOptions {
  /** `COOKIE_SESSION` to rely on the session cookie from an exchange link. */
  readonly token: string;
  /** Origin of the UI server; defaults to the page's own origin. */
  readonly baseUrl?: string;
  readonly fetch?: typeof fetch;
  /** Called when the server rejects the token (403), e.g. after the CLI restarted. */
  readonly onUnauthorized?: () => void;
}

/** Reads `event: change` blocks from an SSE byte stream. */
export const parseSseChunk = (
  buffer: string,
): { readonly events: ReadonlyArray<string>; readonly rest: string } => {
  const blocks = buffer.replaceAll("\r\n", "\n").split("\n\n");
  const rest = blocks.pop() ?? "";
  const events = blocks.flatMap((block) => {
    const line = block.split("\n").find((entry) => entry.startsWith("event:"));
    return line === undefined ? [] : [line.slice("event:".length).trim()];
  });
  return { events, rest };
};

export function createHttpClient(options: HttpClientOptions): MemoryClient {
  const doFetch = options.fetch ?? globalThis.fetch.bind(globalThis);
  const base = options.baseUrl ?? "";
  // The cookie goes along by itself (same origin); the server wants the CSRF header with it.
  const headers: Record<string, string> =
    options.token === COOKIE_SESSION ? { [CSRF_HEADER]: "1" } : { [TOKEN_HEADER]: options.token };

  const send = async <T>(path: string, init: RequestInit): Promise<T> => {
    const response = await doFetch(`${base}/api/${path}`, init);
    if (response.status === 403) options.onUnauthorized?.();
    const body = (await response.json().catch(() => null)) as
      | { readonly ok: true; readonly value: T }
      | { readonly ok: false; readonly error: string }
      | null;
    if (body === null) throw new Error(`Memory server returned ${response.status}`);
    if (!body.ok) throw new Error(body.error);
    return body.value;
  };

  const call = <T>(method: string, args: ReadonlyArray<unknown>): Promise<T> =>
    send(method, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ args }),
    });
  const get = <T>(path: string): Promise<T> => send(path, { method: "GET", headers });

  const listeners = new Set<() => void>();
  let controller: AbortController | null = null;

  const emit = () => {
    for (const listener of listeners) listener();
  };

  const stream = async (signal: AbortSignal) => {
    let backoff = 1_000;
    let connected = false;
    while (!signal.aborted) {
      try {
        const response = await doFetch(`${base}/api/events`, { headers, signal });
        if (response.status === 403) options.onUnauthorized?.();
        if (!response.ok || response.body === null) throw new Error(`events ${response.status}`);
        // Changes made while disconnected were missed; let views catch up once.
        if (connected) emit();
        connected = true;
        backoff = 1_000;
        const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
        let buffer = "";
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          const parsed = parseSseChunk(buffer + value);
          buffer = parsed.rest;
          if (parsed.events.includes("change")) emit();
        }
      } catch {
        if (signal.aborted) return;
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, backoff);
        signal.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            resolve();
          },
          { once: true },
        );
      });
      backoff = Math.min(MAX_BACKOFF_MS, backoff * 2);
    }
  };

  return {
    list: (input) => call("list", [input]),
    get: (id) => call("get", [id]),
    graph: (options) =>
      get(
        options?.history === undefined ? "graph" : `graph?history=${options.history ? "1" : "0"}`,
      ),
    explain: (input) => call("explain", [input]),
    primer: () => call("primer", []),
    activity: (limit) => call("activity", [limit]),
    remember: (input) => call("remember", [input]),
    correct: (id, statement) => call("correct", [id, statement]),
    action: (id, action) => call("action", [id, action]),
    moveEntity: (id, x, y) => call("moveEntity", [id, x, y]),
    placeEntities: (positions) => call("placeEntities", [positions]),
    connect: (input) => call("connect", [input]),
    checkup: () => get("checkup"),
    resolveCheckup: (action) => call("checkup/resolve", [action]),
    bootstrap: (options) => call("bootstrap", options === undefined ? [] : [options]),
    saveLocalLayout: async (positions) => {
      await call("layout", [positions]);
    },
    resetLocalLayout: async () => {
      await call("layout/reset", []);
    },
    syncStatus: () => call("syncStatus", []),
    syncNow: () => call("syncNow", []),
    subscribe(onChange) {
      listeners.add(onChange);
      if (controller === null) {
        controller = new AbortController();
        void stream(controller.signal);
      }
      return () => {
        listeners.delete(onChange);
        if (listeners.size === 0 && controller !== null) {
          controller.abort();
          controller = null;
        }
      };
    },
  };
}
