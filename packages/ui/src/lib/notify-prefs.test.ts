import { DEFAULT_NOTIFY_PREFS, type NotifyPrefPatch, type NotifyPrefs } from "@hermes/protocol";
import { describe, expect, it, vi } from "vitest";
import { NotifyPrefsStore, scopeToggle } from "./notify-prefs";
import { localSessionNotifier } from "./device-notify";
import type { Host } from "../platform/host";

const api = (over: Partial<NotifyPrefs> = {}, projectChats: Record<string, string> = {}) => {
  let cur: NotifyPrefs = { ...DEFAULT_NOTIFY_PREFS, ...over };
  return {
    notifyPrefs: vi.fn(async () => ({ ...cur, projectChats })),
    setNotifyPref: vi.fn(async (p: NotifyPrefPatch) => {
      if (p.scope === "global") cur = { ...cur, ...(p.on !== undefined ? { on: p.on } : {}), events: { ...cur.events, ...p.events } };
      else { const k = p.scope === "chat" ? "chats" : p.scope === "project" ? "projects" : "workspaces"; const m = { ...cur[k] }; if (p.on === null) delete m[p.id]; else m[p.id] = p.on; cur = { ...cur, [k]: m }; }
      return cur;
    }),
  };
};

describe("notify prefs store", () => {
  it("loads once, resolves chat > project > workspace > global, and applies changes at once", async () => {
    const a = api({ projects: { p1: false } }, { c2: "p1" });
    const s = new NotifyPrefsStore(a as never);
    await Promise.all([s.load(), s.load()]);
    expect(a.notifyPrefs).toHaveBeenCalledTimes(1);
    expect(s.allowed("done", { sessionId: "c1" })).toBe(true);
    expect(s.allowed("done", { sessionId: "c2" })).toBe(false); // in project p1 (off)
    const seen: boolean[] = [];
    s.subscribe((p) => seen.push(!!p?.chats.c2));
    await s.set({ scope: "chat", id: "c2", on: true });
    expect(seen[0]).toBe(true); // optimistic
    expect(s.allowed("done", { sessionId: "c2" })).toBe(true);
    expect(scopeToggle(s.prefs, "chat", { sessionId: "c2" })).toEqual({ on: true, next: { scope: "chat", id: "c2", on: false } });
  });

  it("a refused change puts the previous prefs back and throws", async () => {
    const a = api();
    a.setNotifyPref.mockRejectedValueOnce(new Error("offline"));
    const s = new NotifyPrefsStore(a as never);
    await s.load();
    await expect(s.set({ scope: "global", on: false })).rejects.toThrow("offline");
    expect(s.prefs?.on).toBe(true);
  });
});

describe("local notices follow the prefs", () => {
  it("a muted chat or event raises no local notice; the event type is passed per transition", () => {
    const store = new Map([["vixi.notify.device", "local"]]);
    vi.stubGlobal("window", new EventTarget());
    vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });
    const notify = vi.fn(async () => undefined);
    const host = { kind: "desktop", notify } as unknown as Host;
    const asked: Array<[string, string, string | null]> = [];
    const sink = localSessionNotifier(host, () => null, (ev, sid, ws) => { asked.push([ev, sid, ws]); return sid !== "muted"; });
    const frame = (sessionId: string, runState: string, workspace: unknown = null) => ({ sessionId, runState, runId: "r1", title: "T", workspace }) as never;
    sink(frame("muted", "running")); sink(frame("muted", "completed"));
    sink(frame("a", "running", { id: "w1" })); sink(frame("a", "waiting_for_approval", { id: "w1" }));
    expect(notify).toHaveBeenCalledTimes(1);
    expect(asked).toEqual([["done", "muted", null], ["approval", "a", "w1"]]);
    sink.ask("b", { request_id: "q1", kind: "question", swarm_run_id: "s", member_id: "m" });
    expect(asked.at(-1)).toEqual(["question", "b", null]);
    vi.unstubAllGlobals();
  });
});
