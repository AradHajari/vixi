// Service worker entry (MV3, module). Listeners are registered synchronously at top level so Chrome can wake
// the worker for them; the node itself is restored from storage on every start.
import { type Badge, BrowserNode } from "./node";
import { chromeKV } from "./store";
import { CdpManager } from "./tools/cdp";
import { createChromeTools } from "./tools";
import { resetEmulation } from "./tools/devtools";
import { HermesTabs, getTab } from "./tools/tabs";
import { VixiSession } from "./session";
import { SERVERS, type ServerConfig, type Settings, normalizeOrigin, siteOrigin } from "./config";
import { setOwnOrigins } from "./tools/policy";
import { SETTINGS_KEY, type Request, type Status } from "../shared/types";

const WATCHDOG = "hermes-watchdog";
const local = chromeKV(chrome.storage.local);
const sessionKV = chromeKV(chrome.storage.session);
const cdp = new CdpManager(typeof chrome.debugger !== "undefined" ? chrome.debugger : undefined);
const hermesTabs = new HermesTabs(sessionKV);
// Which tabs Vixi is driving right now: the red "Vixi" tab group, the in-page indicator, Stop / Take over.
const vixi = new VixiSession(sessionKV, cdp);
vixi.onRelease = (tabId) => resetEmulation(cdp, tabId);
cdp.onUserCancel = (tabId) => void vixi.stop(tabId, "debugging bar cancelled");
const ua = navigator.userAgent;
const browserName = /Edg\//.test(ua) ? "edge" : /Brave/.test(ua) ? "brave" : /OPR\//.test(ua) ? "opera" : "chrome";

const BADGE: Record<Badge, { color: string; text: string }> = {
  online: { color: "#22c55e", text: " " },
  busy: { color: "#f59e0b", text: " " },
  paused: { color: "#8a91a1", text: " " },
  off: { color: "#8a91a1", text: " " },
  reconnecting: { color: "#f59e0b", text: " " },
};

function setBadge(b: Badge) {
  const v = BADGE[b];
  if (b === "paused" || b === "off") void vixi.releaseAll(b);
  void chrome.action.setBadgeBackgroundColor({ color: v.color }).catch(() => undefined);
  void chrome.action.setBadgeText({ text: v.text }).catch(() => undefined);
  void chrome.action.setTitle({ title: b === "online" ? "Vixi AI: connected" : b === "busy" ? "Vixi is using this browser" : b === "paused" ? "Vixi AI: paused" : b === "reconnecting" ? "Vixi AI: reconnecting" : "Vixi AI: not connected" }).catch(() => undefined);
}

// The origins no tool may touch (tools/policy.ts): production and staging are built in; this adds the configured server
// (a custom origin) and the app / API / edge hosts it announced. Kept current as settings, config or pairing change.
async function refreshOwnOrigins(): Promise<void> {
  const st = await chrome.storage.local.get([SETTINGS_KEY, "config", "paired"]).catch(() => ({} as Record<string, unknown>));
  const settings = st[SETTINGS_KEY] as Partial<Settings> | undefined;
  const urls: Array<string | undefined> = [...Object.values(SERVERS)];
  if (settings?.server === "custom") urls.push(siteOrigin(settings as Settings), normalizeOrigin(settings.customOrigin ?? "") ?? undefined);
  for (const c of [st.config, st.paired] as Array<Partial<ServerConfig> & { origin?: string } | undefined>) {
    if (c) urls.push(c.siteOrigin, c.origin, c.apiUrl, c.edgeUrl, c.appUrl);
  }
  setOwnOrigins(urls);
}
void refreshOwnOrigins();
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && (SETTINGS_KEY in changes || "config" in changes || "paired" in changes)) void refreshOwnOrigins();
});

let node: BrowserNode;

const tools = createChromeTools({
  cdp,
  hermesTabs,
  session: vixi,
  browserName,
  allowEvaluate: async () => (await node.settings()).allowEvaluate,
});

node = new BrowserNode({
  local,
  session: sessionKV,
  tools,
  fetch: (...a) => fetch(...a),
  WebSocket,
  openTab: async (url) => {
    await chrome.tabs.create({ url, active: true });
  },
  setBadge,
  broadcast: (status: Status) => {
    chrome.runtime.sendMessage({ type: "statusChanged", status }).catch(() => undefined);
  },
  tabTitle: async (tab) => (await getTab(tab)).title ?? null,
  version: chrome.runtime.getManifest().version,
  userAgent: ua,
});

const ready = node.init();

// Re-creating an alarm resets its schedule, so only create the watchdog when it is missing.
const ensureWatchdog = () =>
  chrome.alarms.get(WATCHDOG).then((a) => (a ? undefined : chrome.alarms.create(WATCHDOG, { periodInMinutes: 1 }))).catch(() => undefined);
void ensureWatchdog();
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === WATCHDOG) void ready.then(() => node.watchdog()).then(() => vixi.sweep());
});

chrome.runtime.onStartup.addListener(() => {
  void ready.then(() => node.watchdog());
});

// A worker gets no `online` event and its timers stop while the laptop sleeps, so wake-ups come from here: the user coming back
// (idle -> active, also after the screen unlocks), a browser window gaining focus and any tab activity. Each one only nudges
// (throttled inside): reconnect now if there is no socket, ping the one there is.
const wake = () => void ready.then(() => node.nudge()).catch(() => undefined);
try {
  chrome.idle?.setDetectionInterval(15);
  chrome.idle?.onStateChanged.addListener((st) => { if (st === "active") wake(); });
} catch { /* no idle API (an old browser): the alarm still covers it */ }
chrome.windows?.onFocusChanged.addListener(wake);
chrome.tabs.onActivated.addListener(wake);
chrome.tabs.onCreated.addListener(wake);
(globalThis as unknown as EventTarget).addEventListener?.("online", wake);

// A zip downloaded from a Hermes site carries `server.json` {site} (added by the site's download route), so a
// fresh install talks to the site it came from (production, staging or a custom domain) with no setup.
async function applyBundledServer(): Promise<void> {
  try {
    const r = await fetch(chrome.runtime.getURL("server.json"));
    if (!r.ok) return;
    const site = normalizeOrigin(String(((await r.json()) as { site?: unknown }).site ?? ""));
    if (!site) return;
    const cur = ((await chrome.storage.local.get(SETTINGS_KEY))[SETTINGS_KEY] ?? {}) as Record<string, unknown>;
    const server = site === SERVERS.production ? "production" : site === SERVERS.staging ? "staging" : "custom";
    await chrome.storage.local.set({ [SETTINGS_KEY]: { ...cur, server, customOrigin: server === "custom" ? site : (cur.customOrigin ?? "") } });
  } catch {
    // no server.json (a dev build): keep the defaults
  }
}

chrome.runtime.onInstalled.addListener((d) => {
  void ensureWatchdog();
  if (d.reason === "install") {
    void applyBundledServer()
      .then(() => ready.then(() => node.settingsChanged()))
      .catch(() => undefined)
      .finally(() => void chrome.tabs.create({ url: chrome.runtime.getURL("options.html?welcome=1") }));
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  cdp.forget(tabId);
  void hermesTabs.remove(tabId);
  void vixi.onTabRemoved(tabId);
});

chrome.tabs.onUpdated.addListener((tabId, info) => {
  void vixi.onTabUpdated(tabId, info);
});

/** Messages from the in-page indicator (page/overlay.ts), sent from the tab itself. */
function onOverlayMessage(msg: { type: string; action?: string }, sender: chrome.runtime.MessageSender, sendResponse: (r: unknown) => void): boolean {
  const tabId = sender.tab?.id;
  if (tabId == null) return false;
  if (msg.type === "vixi:hello") {
    void vixi.load().then(() => sendResponse(sender.frameId ? null : vixi.hello(tabId)));
    return true;
  }
  const act = async () => {
    switch (msg.action) {
      case "stop": return vixi.stop(tabId);
      case "takeover": return vixi.takeover(tabId);
      case "handback": return vixi.handback(tabId);
      case "dismiss": return vixi.dismiss(tabId);
      default: return undefined;
    }
  };
  void act().then(() => sendResponse({ ok: true }), () => sendResponse({ ok: false }));
  return true;
}

chrome.runtime.onMessage.addListener((msg: Request, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || !msg || typeof msg !== "object") return false;
  if (typeof (msg as { type?: unknown }).type === "string" && (msg as { type: string }).type.startsWith("vixi:")) {
    return onOverlayMessage(msg as unknown as { type: string; action?: string }, sender, sendResponse);
  }
  const run = async (): Promise<Status | undefined> => {
    await ready;
    switch (msg.type) {
      case "status": return node.getStatus();
      case "connect": return node.startPairing();
      case "cancelPairing": return node.cancelPairing();
      case "disconnect": return node.disconnect();
      case "setPaused": return node.setPaused(!!msg.paused);
      case "settingsChanged": return node.settingsChanged();
      case "reconnect": return node.reconnect();
      case "testConnection": return node.testConnection();
      default: return undefined;
    }
  };
  run().then(sendResponse, (e: Error) => sendResponse({ error: e.message }));
  return true;
});

// For tests and debugging from the service worker console.
(globalThis as unknown as { hermes: unknown }).hermes = { node, cdp, tools, vixi };
