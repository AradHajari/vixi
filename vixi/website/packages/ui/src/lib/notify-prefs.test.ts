import { applyNotifyPatch, DEFAULT_NOTIFY_PREFS, type NotifyPrefPatch, type NotifyPrefs } from "@hermes/protocol";
import { describe, expect, it, vi } from "vitest";
import { applyPrivacyPatch, deviceMuted, NotifyPrefsStore, previewsHidden, scopeToggle, type ClientNotifyPrefs } from "./notify-prefs";
import { localNotice, localSessionNotifier } from "./device-notify";
import type { Host } from "../platform/host";

const api = (over: Partial<NotifyPrefs> = {}, projectChats: Record<string, string> = {}) => {
  let cur: NotifyPrefs = { ...DEFAULT_NOTIFY_PREFS, ...over };
  return {
    notifyPrefs: vi.fn(async () => ({ ...cur, projectChats })),
    setNotifyPref: vi.fn(async (p: NotifyPrefPatch) => {
      if (p.scope === "global") cur = { ...cur, ...(p.on !== undefined ? { on: p.on } : {}), events: { ...cur.events, ...p.events } };
      else if (p.scope === "device") cur = applyNotifyPatch(cur, p);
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

describe("privacy and control prefs (md-notify-srv wire)", () => {
  it("applies previews, quiet hours and per-device mute like the server, with safe defaults", () => {
    const p0: ClientNotifyPrefs = { ...DEFAULT_NOTIFY_PREFS };
    expect(previewsHidden(p0)).toBe(true); // the server's default is "hide"
    const p1 = applyPrivacyPatch(p0, { scope: "global", previews: "show" });
    expect(previewsHidden(p1)).toBe(false);
    const p2 = applyPrivacyPatch(p1, { scope: "global", quiet: { on: true, start: "22:00", end: "07:00", tz: null } });
    expect(p2.quiet?.start).toBe("22:00");
    const p3 = applyPrivacyPatch(applyPrivacyPatch(p2, { scope: "device", id: "d1", muted: true }), { scope: "device", id: "d1", muted: true });
    expect(p3.mutedDevices).toEqual(["d1"]);
    expect(deviceMuted(p3, "d1")).toBe(true);
    expect(deviceMuted(applyPrivacyPatch(p3, { scope: "device", id: "d1", muted: false }), "d1")).toBe(false);
  });

  it("an older control that ignores the new fields leaves the switch as it was", async () => {
    const a = api();
    const s = new NotifyPrefsStore(a as never);
    await s.load();
    await s.setPrivacy({ scope: "global", previews: "show" });
    expect(a.setNotifyPref).toHaveBeenCalledWith({ scope: "global", previews: "show" });
    expect(previewsHidden(s.prefs)).toBe(true); // the server's answer has no `previews`: back to the default
    a.setNotifyPref.mockRejectedValueOnce(new Error("400"));
    await expect(s.setPrivacy({ scope: "device", id: "d1", muted: true })).rejects.toThrow("400");
    expect(deviceMuted(s.prefs, "d1")).toBe(false);
  });
});

describe("background run chats notify nothing locally (docs/AGENTS.md)", () => {
  it("localNotice skips a background frame", () => {
    expect(localNotice("running", { runState: "completed", title: "Daily digest", background: true })).toBeNull();
    expect(localNotice("running", { runState: "completed", title: "Daily digest" })?.kind).toBe("session_done");
  });
});
