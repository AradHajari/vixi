// LIVE end-to-end against the real Hermes Cloud STAGING environment (skipped unless LIVE=1).
// A throwaway user signs up, wakes its instance, the built extension (dist/) in Playwright's Chromium picks
// Staging in Options, pairs through the popup, the user approves the code (what /app/connect/browser does),
// and the instance must list the browser node (GET edge /u/hermes-cloud/nodes). FULL=1 adds real chats that
// should drive this browser through the user_browser_* tools. Cleanup: disconnect (revokes the device), put the
// instance to sleep (staging caps awake instances at 15), close the browser.
//
//   pnpm --filter @hermes/browser-extension build
//   LIVE=1 [FULL=1] pnpm --filter @hermes/browser-extension exec playwright test e2e/live-staging.spec.ts
//
// Evidence (scrubbed of tokens): evidence/BROWSER/live-staging/.
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type BrowserContext, type Page, chromium, expect, test } from "@playwright/test";
import { HermesClient, loadOrCreateDeviceKey, memoryStore, toChatEvent, readSse } from "../../../packages/client/src/index";
import { SERVERS } from "../src/background/config";
import type { Status } from "../src/shared/types";

const LIVE = process.env.LIVE === "1";
const FULL = process.env.FULL === "1";
const SITE = process.env.SITE ?? SERVERS.staging;
const DIST = fileURLToPath(new URL("../dist", import.meta.url));
const OUT = fileURLToPath(new URL("../../../evidence/BROWSER/live-staging/", import.meta.url));
const REPORT = FULL ? "report-full.json" : "report.json";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test.describe.configure({ mode: "serial" });
test.skip(!LIVE, "live staging test: set LIVE=1");

// ---------------------------------------------------------------- evidence (never write secrets)
const JWT = /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g;
function scrub(v: unknown): unknown {
  if (typeof v === "string") return v.replace(JWT, "<jwt>").replace(/(Bearer\s+)[^\s"']+/gi, "$1<redacted>");
  if (Array.isArray(v)) return v.map(scrub);
  if (v && typeof v === "object") {
    return Object.fromEntries(Object.entries(v).map(([k, x]) =>
      /token|authorization|secret|password|refresh|sig$/i.test(k) ? [k, "<redacted>"] : [k, scrub(x)]));
  }
  return v;
}
const report: Record<string, unknown> = { site: SITE, startedAt: new Date().toISOString(), steps: [] as unknown[] };
const steps = report.steps as Array<Record<string, unknown>>;
function saveJson(name: string, v: unknown) {
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, name), JSON.stringify(scrub(v), null, 2) + "\n");
}
function log(s: Record<string, unknown>) {
  steps.push({ at: new Date().toISOString(), ...s });
  saveJson(REPORT, report);
  console.log(JSON.stringify(scrub(s)).slice(0, 600));
}

// ---------------------------------------------------------------- shared state
let client: HermesClient;
let context: BrowserContext;
let userDataDir: string;
let extensionId: string;
let popup: Page;
let browserDeviceId = "";

async function extStatus(): Promise<Status> {
  return popup.evaluate(() => chrome.runtime.sendMessage({ type: "status" })) as Promise<Status>;
}

test.beforeAll(async () => {
  test.setTimeout(240_000);
  // Config discovery: the same file the extension reads.
  const cfg = (await (await fetch(`${SITE}/config.json`, { cache: "no-store" })).json()) as { apiUrl: string; edgeUrl: string; webUrl?: string };
  log({ step: "config.json", apiUrl: cfg.apiUrl, edgeUrl: cfg.edgeUrl, webUrl: cfg.webUrl });
  const store = memoryStore();
  client = new HermesClient({
    apiUrl: cfg.apiUrl, edgeUrl: cfg.edgeUrl, store, device: { name: "browser-ext-live-e2e", platform: "web" },
    deviceKey: () => loadOrCreateDeviceKey(store, (n) => new Uint8Array(randomBytes(n))),
  });
  const email = `browser+${Date.now()}@hermes.test`;
  const auth = await client.signup(email, randomBytes(12).toString("base64url"), "Browser Live E2E");
  report.email = email;
  report.userId = auth.user.id;
  log({ step: "signup", user: auth.user.id, email });

  const woke = await client.wake();
  log({ step: "wake", status: woke.status });
  const t0 = Date.now();
  for (;;) {
    const s = await client.instance();
    if (s.status === "running") break;
    if (s.status === "error") throw new Error("instance error");
    if (Date.now() - t0 > 180_000) throw new Error(`instance not running after 180 s (${s.status})`);
    await sleep(3000);
  }
  log({ step: "instance running", seconds: (Date.now() - t0) / 1000 });

  userDataDir = mkdtempSync(join(tmpdir(), "hermes-ext-live-"));
  context = await chromium.launchPersistentContext(userDataDir, {
    channel: "chromium",
    headless: process.env.HEADED !== "1",
    args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`],
    viewport: { width: 1200, height: 800 },
  });
  let [sw] = context.serviceWorkers();
  sw ??= await context.waitForEvent("serviceworker");
  extensionId = new URL(sw.url()).host;
});

test.afterAll(async () => {
  test.setTimeout(90_000);
  // 6. cleanup: disconnect (revokes the device), sleep the instance, close the browser
  try {
    if (popup && !popup.isClosed()) {
      const s = await extStatus();
      if (s.phase !== "unpaired") {
        const after = (await popup.evaluate(() => chrome.runtime.sendMessage({ type: "disconnect" }))) as Status;
        log({ step: "extension disconnect", phase: after.phase });
      }
    }
  } catch (e) {
    log({ step: "extension disconnect failed", error: (e as Error).message });
  }
  if (client?.signedIn) {
    try {
      const devs = await client.devices();
      const mine = devs.find((d) => d.id === browserDeviceId);
      log({ step: "browser device after disconnect", device: mine ? { name: mine.name, platform: mine.platform, revokedAt: mine.revokedAt ?? null } : "gone" });
    } catch (e) { log({ step: "devices failed", error: (e as Error).message }); }
    try {
      const s = await client.sleep(true);
      log({ step: "instance to sleep", status: s.status });
    } catch (e) { log({ step: "sleep failed", error: (e as Error).message }); }
    try { await client.logout(); } catch { /* ignore */ }
  }
  await context?.close().catch(() => undefined);
  if (userDataDir) rmSync(userDataDir, { recursive: true, force: true });
  report.finishedAt = new Date().toISOString();
  saveJson(REPORT, report);
});

// ---------------------------------------------------------------- phase 1
test("pair the extension with staging and the instance lists it as a browser node", async () => {
  test.setTimeout(180_000);
  const options = await context.newPage();
  await options.goto(`chrome-extension://${extensionId}/options.html`);
  await options.locator('input[name="server"][value="staging"]').check();
  await options.locator("#device-name").fill("Live E2E Chrome");
  await options.locator("#device-name").dispatchEvent("change");
  await expect(options.locator("#saved")).toHaveText("Saved");
  await expect(options.locator("#status")).toContainText(new URL(SITE).host);
  await options.close();

  popup = await context.newPage();
  await popup.setViewportSize({ width: 380, height: 560 });
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(popup.locator("#connect")).toBeVisible();
  const appTab = context.waitForEvent("page", { predicate: (p) => p.url().includes("/app/connect/browser"), timeout: 30_000 });
  await popup.locator("#connect").click();
  await expect(popup.locator("#pair-code")).toBeVisible({ timeout: 30_000 });
  const code = (await popup.locator("#pair-code").textContent())!.trim();
  const app = await appTab;
  log({ step: "pairing started", code, appUrl: app.url() });
  expect(app.url()).toContain(`${new URL(SITE).origin}/app/connect/browser?code=${encodeURIComponent(code)}`);
  await app.close();

  // What the web connect page does on Allow.
  const info = await client.pairInfo(code).catch((e: Error) => ({ error: e.message }));
  log({ step: "pair info", info });
  const appr = await client.approveNode(code);
  browserDeviceId = appr.deviceId;
  log({ step: "approveNode", deviceId: appr.deviceId, name: appr.name });

  await expect(popup.locator("#state")).toContainText("Vixi is ready", { timeout: 90_000 });
  const st = await extStatus();
  log({ step: "extension status", status: st });
  expect(st).toMatchObject({ phase: "online", registered: true, instance: "running", deviceId: appr.deviceId });
  mkdirSync(OUT, { recursive: true });
  await popup.screenshot({ path: join(OUT, "popup-connected.png") });

  // 4. the instance sees the node over the real network
  type NodeRow = { id: string; name: string; online: boolean; caps?: string[]; os?: string; [k: string]: unknown };
  let nodes: { nodes: NodeRow[]; [k: string]: unknown } | undefined;
  let row: NodeRow | undefined;
  for (let i = 0; i < 30 && !row?.online; i++) {
    try {
      nodes = await client.request<{ nodes: NodeRow[] }>("edge", "/u/hermes-cloud/nodes");
      row = nodes.nodes.find((n) => n.id === appr.deviceId);
    } catch (e) {
      if (i % 5 === 0) log({ step: "waiting for /u/hermes-cloud/nodes", error: (e as Error).message });
    }
    if (!row?.online) await sleep(1000);
  }
  saveJson("nodes.json", nodes ?? null);
  log({ step: "edge /u/hermes-cloud/nodes", node: row ?? null });
  expect(row, JSON.stringify(nodes)).toBeTruthy();
  expect(row!.online).toBe(true);
  expect(row!.caps).toContain("browser");

  // Keepalive on the real edge: idle for SOAK_S (default 75 s, > the 20 s heartbeat and typical proxy idle
  // timeouts); the same socket must still be up (no reconnect) and the node still online.
  const soakS = Number(process.env.SOAK_S ?? 75);
  await sleep(soakS * 1000);
  const after = await extStatus();
  const again = await client.request<{ nodes: NodeRow[] }>("edge", "/u/hermes-cloud/nodes");
  const row2 = again.nodes.find((n) => n.id === appr.deviceId);
  log({ step: `after ${soakS} s idle`, phase: after.phase, registered: after.registered, sameSocket: after.connectedSince === st.connectedSince, node: row2 ?? null });
  expect(after).toMatchObject({ phase: "online", registered: true, connectedSince: st.connectedSince });
  expect(row2?.online).toBe(true);
});

// ---------------------------------------------------------------- phase 2 (FULL=1)
interface Turn { tools: Array<{ event: string; name: string }>; text: string; terminal: string | null; seconds: number }

async function chatTurn(sessionId: string, message: string, file: string): Promise<Turn> {
  const t0 = Date.now();
  const res = await client.raw("edge", `/u/api/sessions/${encodeURIComponent(sessionId)}/chat/stream`, {
    method: "POST", json: { message }, headers: { accept: "text/event-stream" },
  });
  const events: Array<{ event: string; data: unknown }> = [];
  const turn: Turn = { tools: [], text: "", terminal: null, seconds: 0 };
  await readSse(res, (e) => {
    let data: unknown = e.data;
    try { data = JSON.parse(e.data); } catch { /* text */ }
    // Screenshots come back as base64 images: keep the transcript readable.
    events.push({ event: e.event, data: JSON.parse(JSON.stringify(data, (_k, v) => (typeof v === "string" && v.length > 4000 ? `${v.slice(0, 200)}…<${v.length} chars>` : v))) });
    const ce = toChatEvent(e);
    if (ce.type === "assistant.delta") turn.text += (ce as { delta: string }).delta;
    if (ce.type.startsWith("tool.")) turn.tools.push({ event: ce.type, name: (ce as { name: string }).name });
    if (ce.type.startsWith("run.")) turn.terminal = ce.type;
  });
  turn.seconds = (Date.now() - t0) / 1000;
  if (!turn.text) {
    const done = events.find((e) => e.event === "assistant.completed")?.data as { content?: string; text?: string } | undefined;
    turn.text = done?.content ?? done?.text ?? "";
  }
  saveJson(file, { message, ...turn, events });
  return turn;
}

test("FULL: a real chat drives this browser through the user_browser_* tools", async () => {
  test.skip(!FULL, "phase 2: set FULL=1 (needs the instance image with the user_browser_* tools)");
  test.setTimeout(600_000);
  // Something to find in the tab list.
  const local = await context.newPage();
  await local.goto("https://example.org/");
  const sess = await client.createSession("browser live e2e");
  log({ step: "chat session", id: sess.id });

  const t1 = await chatTurn(sess.id,
    "Using my own browser (the user_browser tools), list my open tabs, then open https://example.com in a new tab and tell me the page's main heading exactly.",
    "chat-1.json");
  const names1 = t1.tools.filter((t) => t.event === "tool.started").map((t) => t.name);
  log({ step: "chat 1", tools: names1, terminal: t1.terminal, seconds: t1.seconds, answer: t1.text.slice(0, 1200) });
  expect(names1).toContain("user_browser_tabs");
  expect(names1.some((n) => /^user_browser_(open|snapshot|text)$/.test(n))).toBe(true);
  expect(t1.text).toContain("Example Domain");

  const t2 = await chatTurn(sess.id, "Take a screenshot of that example.com tab in my browser and describe it in one sentence.", "chat-2.json");
  const names2 = t2.tools.filter((t) => t.event === "tool.started").map((t) => t.name);
  log({ step: "chat 2", tools: names2, terminal: t2.terminal, seconds: t2.seconds, answer: t2.text.slice(0, 1200) });
  expect(names2).toContain("user_browser_screenshot");
  expect(t2.text).toMatch(/example\.com|Example Domain/i);
});
