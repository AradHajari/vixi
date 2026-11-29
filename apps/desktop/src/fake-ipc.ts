import type { Ipc } from "./ipc";

/** An in-memory Ipc for tests: record calls, answer from `handlers`, emit events by hand. */
export function fakeIpc(handlers: Record<string, (args: Record<string, unknown>) => unknown> = {}) {
  const calls: Array<{ cmd: string; args: Record<string, unknown> }> = [];
  const listeners = new Map<string, Set<(p: never) => void>>();
  const ipc: Ipc = {
    invoke: async (cmd, args = {}) => { calls.push({ cmd, args }); const h = handlers[cmd]; if (!h) throw new Error(`no handler for ${cmd}`); return h(args) as never; },
    invokeRaw: async (cmd, body, headers = {}) => { calls.push({ cmd, args: { raw: body, headers } }); const h = handlers[cmd]; if (!h) throw new Error(`no handler for ${cmd}`); return h({ raw: body, headers }) as never; },
    listen: async (ev, cb) => { const s = listeners.get(ev) ?? new Set(); s.add(cb as never); listeners.set(ev, s); return () => { s.delete(cb as never); }; },
  };
  const emit = (ev: string, payload: unknown) => listeners.get(ev)?.forEach((cb) => cb(payload as never));
  return { ipc, calls, emit, listenerCount: (ev: string) => listeners.get(ev)?.size ?? 0 };
}
