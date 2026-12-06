// public/sw.js with a fake service worker global: alerts, the silent clear, the badge, Approve / Deny actions (never
// money) and the url of every kind, including the new device kinds (docs/NOTIFICATIONS.md).
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";

const SRC = readFileSync(fileURLToPath(new URL("../public/sw.js", import.meta.url)), "utf8");

function load() {
  const handlers: Record<string, (e: unknown) => void> = {};
  const shown: Array<{ title: string; opts: Record<string, unknown> }> = [];
  const closed: string[] = [];
  const badge: Array<number | "clear"> = [];
  const opened: string[] = [];
  const posted: unknown[] = [];
  const notes = () => shown.map((n) => ({ tag: n.opts.tag as string, close: () => closed.push(n.opts.tag as string) }));
  const clients: Array<{ url: string; focus: () => Promise<void>; postMessage: (m: unknown) => void }> = [];
  const self = {
    location: { origin: "https://app.example" },
    navigator: { setAppBadge: async (n: number) => { badge.push(n); }, clearAppBadge: async () => { badge.push("clear"); } },
    registration: {
      showNotification: async (title: string, opts: Record<string, unknown>) => { shown.push({ title, opts }); },
      getNotifications: async ({ tag }: { tag: string }) => notes().filter((n) => n.tag === tag),
    },
    clients: { matchAll: async () => clients, openWindow: async (u: string) => { opened.push(u); }, claim: async () => undefined },
    skipWaiting: () => undefined,
    addEventListener: (k: string, fn: (e: unknown) => void) => { handlers[k] = fn; },
  };
  runInNewContext(SRC, { self, URL, Promise, Number, Math });
  const push = async (payload: unknown) => {
    let p: Promise<unknown> = Promise.resolve();
    handlers.push!({ data: { json: () => payload, text: () => "" }, waitUntil: (x: Promise<unknown>) => { p = x; } });
    await p;
  };
  const click = async (i: number, action = "") => {
    let p: Promise<unknown> = Promise.resolve();
    handlers.notificationclick!({ action, notification: { data: shown[i]!.opts.data, close: () => undefined }, waitUntil: (x: Promise<unknown>) => { p = x; } });
    await p;
  };
  return { push, click, shown, closed, badge, opened, posted, clients };
}

describe("service worker", () => {
  it("shows an alert with its tag, badge and quiet-hours silence", async () => {
    const w = load();
    await w.push({ title: "Done", body: "x", url: "/app?s=c1", kind: "session_done", tag: "session:c1", badge: 2, silent: true, data: { sessionId: "c1" } });
    expect(w.shown[0]!.opts).toMatchObject({ tag: "session:c1", silent: true, renotify: false });
    expect(w.shown[0]!.opts.actions).toBeUndefined();
    expect(w.badge).toEqual([2]);
  });

  it("a clear closes the notice with that tag and shows nothing", async () => {
    const w = load();
    await w.push({ title: "Needs OK", kind: "session_input", url: "/app?s=c1", tag: "session:c1", data: { sessionId: "c1", runId: "r1" } });
    await w.push({ title: "Other", kind: "session_done", url: "/app?s=c2", data: { sessionId: "c2" } });
    await w.push({ type: "clear", kind: "clear", tag: "session:c1", badge: 0 });
    expect(w.shown).toHaveLength(2);
    expect(w.closed).toEqual(["session:c1"]);
    expect(w.badge).toEqual(["clear"]);
  });

  it("Approve / Deny only on a non-money approval, opening the chat with ?approve=", async () => {
    const w = load();
    await w.push({ title: "OK?", kind: "session_input", url: "/app?s=c1", data: { sessionId: "c1", runId: "r1" } });
    await w.push({ title: "Helper", kind: "helper_input", url: "/app?s=c1&helper=sw1:m1", data: { sessionId: "c1", requestId: "q1", askKind: "approval" } });
    await w.push({ title: "Helper asks", kind: "helper_input", url: "/app?s=c1", data: { sessionId: "c1", requestId: "q2", askKind: "question" } });
    await w.push({ title: "Pay $20?", kind: "approval", url: "/app/payments?id=p1", data: { paymentId: "p1" } });
    await w.push({ title: "Paid", kind: "payment_completed", url: "/app/payments", data: {} });
    await w.push({ title: "Mac", kind: "node_approval", url: "/app?s=c1", data: { sessionId: "c1" } });
    expect(w.shown.map((n) => !!n.opts.actions)).toEqual([true, true, false, false, false, false]);
    await w.click(0, "approve");
    await w.click(1, "deny");
    await w.click(3, "approve"); // a money notice has no buttons: any click only opens it
    expect(w.opened).toEqual([
      "https://app.example/app?s=c1&approve=r1&choice=once",
      "https://app.example/app?s=c1&helper=sw1%3Am1&approve=q1&choice=deny",
      "https://app.example/app/payments?id=p1",
    ]);
  });

  it("opens the right page for every kind, the new ones included", async () => {
    const w = load();
    const kinds: Array<[unknown, string]> = [
      [{ kind: "device_paired", data: { deviceId: "d2" } }, "/app/devices"],
      [{ kind: "device_removed", data: { deviceId: "d2" } }, "/app/devices"],
      [{ kind: "computer_offline", data: { deviceId: "d2", sessionId: "c9" } }, "/app?s=c9"],
      [{ kind: "computer_offline", data: { deviceId: "d2" } }, "/app/devices"],
      [{ kind: "work_moved", data: { sessionId: "c9", to: "cloud" } }, "/app?s=c9"],
      [{ kind: "computer_attention", data: { deviceId: "d2", reason: "permission" } }, "/app/devices"],
      [{ kind: "session_done", data: { sessionId: "c1" } }, "/app?s=c1"],
      [{ kind: "automation_done", url: "/app/automations?id=a1", data: {} }, "/app/automations?id=a1"],
    ];
    for (const [p] of kinds) await w.push({ title: "t", ...(p as object) });
    for (let i = 0; i < kinds.length; i++) await w.click(i);
    expect(w.opened).toEqual(kinds.map(([, u]) => `https://app.example${u}`));
  });

  it("routes an open app tab in place instead of opening a window", async () => {
    const w = load();
    const got: unknown[] = [];
    w.clients.push({ url: "https://app.example/app", focus: async () => undefined, postMessage: (m) => got.push(m) });
    await w.push({ title: "t", kind: "session_done", url: "/app?s=c1", data: { sessionId: "c1" } });
    await w.click(0);
    expect(got).toEqual([{ type: "vixi:open", url: "/app?s=c1" }]);
    expect(w.opened).toEqual([]);
  });
});
