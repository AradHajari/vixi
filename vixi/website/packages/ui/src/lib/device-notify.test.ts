import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mockHost, type Host } from "../platform/host";
import {
  NOTIFY_CHANGE, NotifyError, disableNotifications, enableNotifications, helperNoticePath, noticeTarget, localNotice, localNotificationsOn, localSessionNotifier, notificationsOn, notifyMode, notifySetup, reminderAlert, upgradeNotifyMode, watchDeviceNotifications,
} from "./device-notify";

const KEY = "vixi.notify.device";
let store: Map<string, string>;
const client = { vapidPublicKey: vi.fn(async () => null), setPushToken: vi.fn(async () => undefined), clearPushToken: vi.fn(async () => undefined) };

beforeEach(() => {
  store = new Map();
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });
});
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

const mobile = (over: Partial<Host> = {}) => mockHost({ kind: "mobile", platform: "android", ...over });
const push = (r: "on" | "denied" | "failed") => ({ enable: vi.fn(async () => r), disable: vi.fn(async () => undefined) });

describe("notifyMode", () => {
  it("mobile: native with remote push, local without it, none without notify", () => {
    expect(notifyMode(mobile({ push: push("on") }))).toBe("native");
    expect(notifyMode(mobile({ notify: async () => undefined }))).toBe("local");
    expect(notifyMode(mobile())).toBeNull();
  });
  it("desktop with notify is local", () => {
    expect(notifyMode(mockHost({ kind: "desktop", notify: async () => undefined }))).toBe("local");
  });
});

describe("enableNotifications", () => {
  it("maps the native result to NotifyError codes", async () => {
    await expect(enableNotifications(mobile({ push: push("denied") }), client)).rejects.toMatchObject({ code: "denied" });
    await expect(enableNotifications(mobile({ push: push("failed") }), client)).rejects.toMatchObject({ code: "failed" });
    await expect(enableNotifications(mobile({ push: push("failed") }), client)).rejects.toBeInstanceOf(NotifyError);
    expect(store.get(KEY)).toBeUndefined();
    await enableNotifications(mobile({ push: push("on") }), client);
    expect(store.get(KEY)).toBe("native");
  });
  it("local mode asks the OS permission and stores the mode", async () => {
    const denied = mobile({ notify: async () => undefined, notifyPermission: async () => false });
    await expect(enableNotifications(denied, client)).rejects.toMatchObject({ code: "denied" });
    const h = mobile({ notify: async () => undefined, notifyPermission: async () => true });
    await enableNotifications(h, client);
    expect(store.get(KEY)).toBe("local");
    expect(await notificationsOn(h)).toBe(true);
    await disableNotifications(h, client);
    expect(store.has(KEY)).toBe(false);
  });
});

describe("stored mode", () => {
  it("is on only for the mode that was turned on; legacy \"1\" stays on", async () => {
    const native = mobile({ push: push("on") });
    const local = mobile({ notify: async () => undefined });
    store.set(KEY, "local");
    expect(await notificationsOn(local)).toBe(true);
    expect(await notificationsOn(native)).toBe(false);
    store.set(KEY, "1");
    expect(await notificationsOn(local)).toBe(true);
    expect(await notificationsOn(native)).toBe(true);
  });
});

describe("upgradeNotifyMode", () => {
  it("switches local to native quietly when the permission is already granted", async () => {
    store.set(KEY, "local");
    const p = push("on");
    await upgradeNotifyMode(mobile({ push: p, notify: async () => undefined, notifyPermission: async () => true }), client);
    expect(p.enable).toHaveBeenCalled();
    expect(store.get(KEY)).toBe("native");
  });
  it("does nothing without permission, for other stored values, or without remote push", async () => {
    const p = push("on");
    store.set(KEY, "local");
    await upgradeNotifyMode(mobile({ push: p, notifyPermission: async () => false }), client);
    store.set(KEY, "native");
    await upgradeNotifyMode(mobile({ push: p, notifyPermission: async () => true }), client);
    store.delete(KEY);
    await upgradeNotifyMode(mobile({ push: p, notifyPermission: async () => true }), client);
    expect(p.enable).not.toHaveBeenCalled();
    store.set(KEY, "local");
    await upgradeNotifyMode(mobile({ notify: async () => undefined, notifyPermission: async () => true }), client);
    expect(store.get(KEY)).toBe("local");
  });
  it("leaves the stored value when the upgrade fails", async () => {
    store.set(KEY, "local");
    await upgradeNotifyMode(mobile({ push: push("failed"), notifyPermission: async () => true }), client);
    expect(store.get(KEY)).toBe("local");
  });
});

const tick = () => new Promise((r) => setTimeout(r, 0));
const desktop = (allow: boolean) => mockHost({ kind: "desktop", notify: async () => undefined, notifyPermission: async () => allow });

describe("device notifications (UX-CONN-12)", () => {
  it("every watcher (Settings and each reminder chip) follows enable/disable at once", async () => {
    const a: boolean[] = [], b: boolean[] = [];
    const h = desktop(true);
    const stopA = watchDeviceNotifications(h, (v) => a.push(v));
    const stopB = watchDeviceNotifications(h, (v) => b.push(v));
    await tick();
    expect([a, b]).toEqual([[false], [false]]);
    let events = 0;
    window.addEventListener(NOTIFY_CHANGE, () => { events++; });
    await enableNotifications(h, client);
    await tick();
    expect(events).toBe(1);
    expect([a.at(-1), b.at(-1)]).toEqual([true, true]);   // the chips hide
    stopB();
    await disableNotifications(h, client);
    await tick();
    expect(a.at(-1)).toBe(false);
    expect(b.at(-1)).toBe(true);                            // unsubscribed
    stopA();
  });

  it("turning off tells the other views only after the device's push is actually gone", async () => {
    const order: string[] = [];
    const h = mobile({ push: { enable: async () => "on", disable: async () => { await tick(); order.push("push off"); } } });
    window.addEventListener(NOTIFY_CHANGE, () => order.push("event"));
    await disableNotifications(h, client);
    expect(order).toEqual(["push off", "event"]);
  });

  it("a refusal throws denied and leaves notifications off", async () => {
    const h = desktop(false);
    await expect(enableNotifications(h, client)).rejects.toSatisfy((e) => e instanceof NotifyError && e.code === "denied");
    const seen: boolean[] = [];
    const stop = watchDeviceNotifications(h, (v) => seen.push(v));
    await tick();
    expect(seen).toEqual([false]);
    stop();
  });
});

describe("reminder_done alerts (BUG-CONN-5)", () => {
  const front = { openSessionId: "s_other", visible: true, focused: true, localOn: false };
  it("toasts with an Open target for the reminder's chat", () => {
    const a = reminderAlert({ sessionId: "cron_ab_20261029", summary: "Drink water" }, front);
    expect(a).toMatchObject({ toast: true, notify: false, summary: "Drink water", path: "/app?s=cron_ab_20261029" });
  });
  it("no toast while the user is looking at that chat", () => {
    expect(reminderAlert({ sessionId: "s1" }, { ...front, openSessionId: "s1" }).toast).toBe(false);
    expect(reminderAlert({ sessionId: "s1" }, { ...front, openSessionId: "s1", visible: false }).toast).toBe(true); // tab hidden
  });
  it("desktop shells with notifications on raise a system notification when the app is not in front", () => {
    expect(reminderAlert({ sessionId: "s1" }, { ...front, localOn: true }).notify).toBe(false);          // in front: the toast shows
    expect(reminderAlert({ sessionId: "s1" }, { ...front, localOn: true, focused: false }).notify).toBe(true);
    expect(reminderAlert({ sessionId: "s1" }, { ...front, localOn: true, visible: false }).notify).toBe(true);
    expect(reminderAlert({ sessionId: "s1" }, { ...front, focused: false }).notify).toBe(false);         // off, or push devices
  });
  it("tolerates a malformed body", () => {
    expect(reminderAlert(null, front)).toMatchObject({ sessionId: null, summary: null, path: "/app", toast: true });
    expect(reminderAlert({ sessionId: 5, summary: " " }, front)).toMatchObject({ sessionId: null, summary: null });
  });
  it("local notifications count as on only after the user turned them on", async () => {
    const h = desktop(true);
    expect(localNotificationsOn(h)).toBe(false);
    await enableNotifications(h, client);
    expect(localNotificationsOn(h)).toBe(true);
  });
});

// QA-010: an iPhone/iPad browser tab has no PushManager (iOS web push exists only for a web app added to the Home Screen,
// iOS 16.4+), so notifyMode is null there. The user must be told how to get notifications instead of "not available".
describe("notifySetup (QA-010)", () => {
  const web = mockHost({ kind: "web" });
  const iphone = (os: string, app = "Version/18.0 Mobile/15E148 Safari/604.1") => `Mozilla/5.0 (iPhone; CPU iPhone OS ${os} like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) ${app}`;
  const env = (over: Partial<Parameters<typeof notifySetup>[1]> = {}) => ({ userAgent: iphone("18_1"), platform: "iPhone", maxTouchPoints: 5, standalone: false, webPush: false, ...over });

  it("an iPhone tab (Safari or Chrome) without web push: add to the Home Screen", () => {
    expect(notifySetup(web, env())).toBe("homeScreen");
    expect(notifySetup(web, env({ userAgent: iphone("17_6", "CriOS/130.0.6723.90 Mobile/15E148 Safari/604.1") }))).toBe("homeScreen");
    // iPadOS asks for the desktop site: a Mac user agent with touch.
    expect(notifySetup(web, env({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15", platform: "MacIntel", maxTouchPoints: 5 }))).toBe("homeScreen");
  });
  it("iOS before 16.4 has no web push at all, installed or not: update iOS", () => {
    expect(notifySetup(web, env({ userAgent: iphone("16_3") }))).toBe("updateIos");
    expect(notifySetup(web, env({ userAgent: iphone("15_7_9") }))).toBe("updateIos");
    expect(notifySetup(web, env({ standalone: true, userAgent: iphone("16_1") }))).toBe("updateIos");
  });
  it("nothing to set up where web push works, outside iOS, or in an app", () => {
    expect(notifySetup(web, env({ webPush: true }))).toBeNull();            // installed on the Home Screen, iOS 16.4+
    expect(notifySetup(web, env({ userAgent: iphone("16_4"), webPush: true }))).toBeNull();
    expect(notifySetup(web, env({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15", platform: "MacIntel", maxTouchPoints: 0 }))).toBeNull();
    expect(notifySetup(web, env({ userAgent: "Mozilla/5.0 (Linux; Android 14) Chrome/130.0 Mobile Safari/537.36", platform: "Linux armv8l" }))).toBeNull();
    expect(notifySetup(mobile({ push: push("on") }), env())).toBeNull();     // the phone app has its own push
  });
});

describe("web push enable (QA-010)", () => {
  // Safari and Firefox only show the permission prompt inside the click that asked for it: the prompt must come before
  // any network wait (the VAPID key fetch), or the browser refuses it without asking and web push never turns on.
  it("asks the browser's permission before fetching the VAPID key, then subscribes and registers the token", async () => {
    const order: string[] = [];
    const sub = { options: { applicationServerKey: null }, toJSON: () => ({ endpoint: "https://web.push.apple.com/x", keys: { p256dh: "p", auth: "a" } }), unsubscribe: vi.fn() };
    const reg = { pushManager: { getSubscription: vi.fn(async () => null), subscribe: vi.fn(async () => { order.push("subscribe"); return sub; }) } };
    const w = Object.assign(new EventTarget(), { PushManager: function PushManager() {}, Notification: {} });
    vi.stubGlobal("window", w);
    vi.stubGlobal("Notification", { permission: "default", requestPermission: vi.fn(async () => { order.push("permission"); return "granted"; }) });
    vi.stubGlobal("navigator", { userAgent: "test", serviceWorker: { register: vi.fn(async () => reg), ready: Promise.resolve(reg), getRegistration: vi.fn(async () => reg) } });
    const c = {
      vapidPublicKey: vi.fn(async () => { order.push("vapid"); return "BDXyiGwTfZ4GEEY3PQ_RoFkLTRj06_XsUvMrSCe0dcVUq90aYV0meDYsSxYSXvbXq8gxWrHH-k26ezZy39nuXuk"; }),
      setPushToken: vi.fn(async () => { order.push("token"); }),
      clearPushToken: vi.fn(async () => undefined),
    };
    const h = mockHost({ kind: "web" });
    expect(notifyMode(h)).toBe("webpush");
    await enableNotifications(h, c);
    expect(order).toEqual(["permission", "vapid", "subscribe", "token"]);
    expect(c.setPushToken).toHaveBeenCalledWith(expect.stringContaining("web.push.apple.com"), "webpush");
    expect(store.get(KEY)).toBe("webpush");
  });
});

describe("internal subagent chats (QA-022)", () => {
  it("never raise a local notice", () => {
    const a = { sessionId: "k", runId: "r", runState: "waiting_for_approval", title: "Subagent: RUN CONTEXT (run r)" } as never;
    expect(localNotice("running", a)).toBeNull();
    expect(localNotice("running", { ...(a as object), title: "Real" } as never)?.kind).toBe("session_input");
  });
});

describe("local done notices survive a socket gap", () => {
  const desktop = () => {
    const notify = vi.fn(async (_n: { title: string; body: string; path?: string }) => undefined);
    store.set(KEY, "local");
    return { host: mockHost({ kind: "desktop", notify }), notify };
  };
  it("a run that ended while the socket was down is noticed from the chat list", () => {
    const { host, notify } = desktop();
    const sink = localSessionNotifier(host, () => null);
    sink.sync([{ id: "s1", run_state: "running", run_id: "r1", title: "Trip plan" }, { id: "s2", run_state: "idle", title: "Old" }]);
    expect(notify).not.toHaveBeenCalled();           // the first list only records where each chat stands
    // ...the socket drops, the run ends, its "completed" frame is lost; the reconnect reads the list again:
    sink.sync([{ id: "s1", run_state: "completed", run_id: "r1", title: "Trip plan" }, { id: "s2", run_state: "idle", title: "Old" }]);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0]![0]).toMatchObject({ body: '"Trip plan" is done', path: "/app?s=s1" });
    sink.sync([{ id: "s1", run_state: "completed", run_id: "r1", title: "Trip plan" }]);
    expect(notify).toHaveBeenCalledTimes(1);         // once per run
  });
  it("a frame that arrives late for the same run does not notify twice, and a list row that went idle counts as ended", () => {
    const { host, notify } = desktop();
    const sink = localSessionNotifier(host, () => null);
    sink.sync([{ id: "s1", run_state: "running", run_id: "r1", title: "A" }, { id: "s3", run_state: "waiting_for_approval", run_id: "r3", title: "C" }]);
    sink.sync([{ id: "s1", run_state: "idle", run_id: "r1", title: "A" }, { id: "s3", run_state: "failed", run_id: "r3", title: "C" }]);
    expect(notify.mock.calls.map((c) => c[0].body)).toEqual(['"A" is done', '"C" stopped with an error']);
    sink({ sessionId: "s1", runId: "r1", runState: "completed", lastSeq: 9, title: "A" });
    expect(notify).toHaveBeenCalledTimes(2);
  });
  it("without the first list a 'completed' frame still has nothing to compare with; with it, it notifies", () => {
    const { host, notify } = desktop();
    const cold = localSessionNotifier(host, () => null);
    cold({ sessionId: "s1", runId: "r1", runState: "completed", lastSeq: 9, title: "A" });
    expect(notify).not.toHaveBeenCalled();
    const seeded = localSessionNotifier(host, () => null);
    seeded.sync([{ id: "s1", run_state: "running", run_id: "r1", title: "A" }]);
    seeded({ sessionId: "s1", runId: "r1", runState: "completed", lastSeq: 9, title: "A" });
    expect(notify).toHaveBeenCalledTimes(1);
  });
});

describe("mobile resume does not notify for the chat on screen (#33)", () => {
  it("a visible but not yet focused WebView with the chat open stays quiet; another chat still notifies", () => {
    const notify = vi.fn(async (_n: { title: string; body: string; path?: string }) => undefined);
    store.set(KEY, "local");
    vi.stubGlobal("document", { hasFocus: () => false, visibilityState: "visible" });
    const sink = localSessionNotifier(mobile({ notify }), () => "s1");
    sink.sync([{ id: "s1", run_state: "running", run_id: "r1", title: "Open" }, { id: "s2", run_state: "running", run_id: "r2", title: "Other" }]);
    sink.sync([{ id: "s1", run_state: "idle", run_id: "r1", title: "Open" }, { id: "s2", run_state: "idle", run_id: "r2", title: "Other" }]);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0]![0]).toMatchObject({ path: "/app?s=s2" });
  });
});

describe("helper asks raise one notice that opens that helper (§14.2)", () => {
  const desktop = () => {
    const notify = vi.fn(async (_n: { title: string; body: string; path?: string }) => undefined);
    store.set(KEY, "local");
    return { host: mockHost({ kind: "desktop", notify }), notify };
  };
  const ask = (id: string, kind = "approval") => ({ request_id: id, kind, swarm_run_id: "run_abc123", member_id: "m2" });
  it("links to the helper's chat with generic words, once per ask", () => {
    const { host, notify } = desktop();
    const sink = localSessionNotifier(host, () => null);
    sink.ask("s1", ask("r1"));
    sink.ask("s1", ask("r1"));
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0]![0]).toEqual({ title: "Vixi AI", body: "A helper needs your OK to continue.", path: "/app?s=s1&helper=run_abc123%3Am2" });
    expect(helperNoticePath("s1", "run_abc123", "m2")).toBe("/app?s=s1&helper=run_abc123%3Am2");
  });
  it("one notice per wait: the root's waiting state right after a helper's ask adds none, and vice versa", () => {
    const { host, notify } = desktop();
    const sink = localSessionNotifier(host, () => null);
    sink.sync([{ id: "s1", run_state: "running", run_id: "x", title: "Trip" }, { id: "s2", run_state: "running", run_id: "y", title: "Other" }]);
    sink.ask("s1", ask("r1", "question"));
    sink({ sessionId: "s1", runId: "x", runState: "waiting_for_approval", lastSeq: 3, title: "Trip" });
    sink({ sessionId: "s2", runId: "y", runState: "waiting_for_approval", lastSeq: 3, title: "Other" });
    sink.ask("s2", ask("r2"));
    expect(notify.mock.calls.map((c) => c[0].body)).toEqual(["A helper has a question for you.", '"Other" needs your OK to continue']);
  });
  it("stays quiet for the chat on screen", () => {
    const { host, notify } = desktop();
    vi.stubGlobal("document", { hasFocus: () => true, visibilityState: "visible" });
    const sink = localSessionNotifier(host, () => "s1");
    sink.ask("s1", ask("r1"));
    expect(notify).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
  it("a window activated right after a background notice opens its chat; later, or a notice raised while focused, does not", () => {
    expect(noticeTarget({ path: "/app?s=s1", at: 1000 }, 5000)).toBe("/app?s=s1");
    expect(noticeTarget({ path: "/app?s=s1", at: 1000 }, 60_000)).toBeNull();
    expect(noticeTarget(null, 5000)).toBeNull();
  });
});
