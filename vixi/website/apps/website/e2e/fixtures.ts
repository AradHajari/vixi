// Shared E2E fixtures. Works against the mock (default) and a live deployment (E2E_BASE_URL).
// Live constraints: auth is rate limited (20/min/IP) and every account gets a real instance, so each worker
// signs up ONE account, keeps it in one browser context for all its tests (`appPage`), and puts its instance
// to sleep at teardown. Tests that need their own account (sign-up/out flows) sleep it before finishing.
import { evidenceDir } from "./evidence";
import { test as base, expect, type BrowserContext, type Page, type TestInfo } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const API = process.env.E2E_API_URL ?? "";
export const EDGE = process.env.E2E_EDGE_URL ?? "";
export const MOCK = process.env.E2E_MOCK === "1";
export const LIVE = !!process.env.E2E_BASE_URL;
/** Real model latency: first token ~7–11 s, tool runs a few more. */
export const REPLY_TIMEOUT = LIVE ? 150_000 : 20_000;
/** Real instance boot: ~15–25 s on first sign-up, similar for wake. */
export const BOOT_TIMEOUT = LIVE ? 180_000 : 60_000;
/** Live capacity queue: a full staging admits about one sign-up a minute, so a queued sign-up can wait many minutes. */
export const QUEUE_TIMEOUT = LIVE ? 900_000 : 60_000;
const EVIDENCE = evidenceDir("", join(dirname(fileURLToPath(import.meta.url)), "../../../evidence"));

// Expected API business errors (wrong password, revoked, cap exceeded, conflict, rate limited, not configured) log as
// "Failed to load resource"; anything else — page errors, 404/500s, React errors — fails the test.
export const EXPECTED_API = /Failed to load resource: the server responded with a status of (400|401|403|409|429|501)/;

interface Account { email: string; password: string; context: BrowserContext }

/**
 * WebKit logs a socket or cross-origin fetch the page itself cancelled (a reload, a reconnect, a stream it closed, a
 * request cut by a navigation) as an error; Chromium does not. Playwright reports WebKit's fetch one as a page error
 * ("Fetch API cannot load <url> due to access control checks."). Always allowed in WebKit, whatever a test's
 * `allowConsole`; a real CORS fault still fails the Chromium projects.
 */
const WEBKIT_CANCEL_NOISE = [
  /^WebSocket connection to '.*' failed: (WebSocket is closed before the connection is established|The network connection was lost)/,
  // A fetch the page cut (navigation, teardown) on any host: api., edge. or the site itself (/config.json).
  /^pageerror: \/[^ ]+ due to access control checks\.$/,
];

/**
 * E2E_LOCAL_APP=1 (with E2E_BASE_URL): serve the locally built website under the live origin, so a branch build
 * runs against the real API/edge (same origin → CORS unchanged) before it is deployed.
 */
export const LOCAL_APP = LIVE && process.env.E2E_LOCAL_APP === "1" ? `http://127.0.0.1:${process.env.E2E_PORT ?? 3100}` : null;
export async function routeLocal(context: BrowserContext) {
  if (!LOCAL_APP) return;
  const origin = new URL(process.env.E2E_BASE_URL!).origin;
  await context.route((u) => u.origin === origin, async (route) => {
    const u = new URL(route.request().url());
    try {
      const response = await route.fetch({ url: LOCAL_APP + u.pathname + u.search, maxRedirects: 0 });
      const headers = { ...response.headers() };
      if (headers.location) headers.location = headers.location.replace(LOCAL_APP, origin);
      await route.fulfill({ response, headers });
    } catch { /* page navigated away / closed mid-request */ }
  });
}
export async function newContext(browser: import("@playwright/test").Browser, use: import("@playwright/test").PlaywrightTestOptions & import("@playwright/test").PlaywrightWorkerOptions) {
  const context = await browser.newContext({
    baseURL: use.baseURL, viewport: use.viewport, userAgent: use.userAgent, deviceScaleFactor: use.deviceScaleFactor,
    isMobile: use.isMobile, hasTouch: use.hasTouch, permissions: use.permissions,
  });
  await routeLocal(context);
  return context;
}

export const test = base.extend<
  { consoleErrors: string[]; allowConsole: RegExp[]; watch: (p: Page) => void; appPage: Page; freshPage: Page },
  { account: Account }
>({
  allowConsole: [[], { option: true }],
  consoleErrors: [async ({ allowConsole, browserName }, use) => {
    const errors: string[] = [];
    await use(errors);
    const noise = browserName === "webkit" ? WEBKIT_CANCEL_NOISE : [];
    const real = errors.filter((e) => !EXPECTED_API.test(e) && !allowConsole.some((r) => r.test(e)) && !noise.some((r) => r.test(e)));
    expect(real, "console errors").toEqual([]);
  }, { auto: true }],
  watch: async ({ consoleErrors }, use) => {
    await use((p: Page) => {
      p.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text()); });
      p.on("pageerror", (e) => consoleErrors.push(`pageerror: ${e.message}`));
      // Name the failing request: the browser's own "Failed to load resource" message has no URL.
      p.on("response", (r) => { if (r.status() >= 500) consoleErrors.push(`http ${r.status()} ${r.request().method()} ${r.url().replace(/token=[^&]+/, "token=…")}`); });
    });
  },
  context: async ({ context }, use) => { await routeLocal(context); await use(context); },
  page: async ({ page, watch }, use) => { watch(page); await use(page); },

  // One signed-up account + browser context per worker (= per project).
  account: [async ({ browser }, use, workerInfo) => {
    const context = await newContext(browser, workerInfo.project.use as Parameters<typeof newContext>[1]);
    const page = await context.newPage();
    const tag = `w${workerInfo.workerIndex}-${workerInfo.project.name}`;
    const creds = await signUpOn(page, `shared-${tag}`);
    await page.close();
    await use({ ...creds, context });
    const p = await context.newPage();
    await sleepInstance(p).catch(() => undefined);
    await context.close();
  }, { scope: "worker", timeout: 300_000 + QUEUE_TIMEOUT }],

  // A brand-new account for tests that spend model budget (staging caps each user's model spend),
  // put to sleep at the end so live runs never pile up awake instances.
  freshPage: async ({ browser, watch }, use, info) => {
    const context = await newContext(browser, info.project.use as Parameters<typeof newContext>[1]);
    const page = await context.newPage();
    watch(page);
    await signUpOn(page, `fresh-${info.project.name}`);
    await use(page);
    await sleepInstance(page).catch(() => undefined);
    await context.close();
  },

  appPage: async ({ account, watch }, use) => {
    const page = await account.context.newPage();
    watch(page);
    await page.goto("/app");
    await readyComposer(page);
    await use(page);
    await page.close();
  },
});
export { expect };

export async function shot(page: Page, task: string, name: string, info: TestInfo, opts: { fullPage?: boolean } = {}) {
  const dir = join(EVIDENCE, task, LIVE ? "live" : "");
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: join(dir, `${name}-${info.project.name}.png`), fullPage: opts.fullPage ?? false });
}

export function uniqueEmail(tag: string, info?: TestInfo) {
  return `e2e-${tag}${info ? "-" + info.project.name : ""}-${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}@hermes.test`;
}

export const isMobile = (info: TestInfo) => info.project.name === "mobile" || info.project.name === "mobile-webkit";

/** Fills labelled fields until the values hold: under load (WebKit especially) hydration can land after a fill and reset one. */
export async function fillHeld(page: Page, fields: Array<[label: string, value: string]>) {
  await expect(async () => {
    for (const [label, v] of fields) if (await page.getByLabel(label).inputValue() !== v) await page.getByLabel(label).fill(v);
    await page.waitForTimeout(250);
    for (const [label, v] of fields) expect(await page.getByLabel(label).inputValue()).toBe(v);
  }).toPass({ timeout: 20_000 });
}

async function signUpOn(page: Page, tag: string, onCreating?: () => Promise<void>) {
  const email = uniqueEmail(tag);
  const password = "correct-horse-42";
  await page.goto("/signup");
  await fillHeld(page, [["Name", "Test User"], ["Email", email], ["Password", password]]);
  await page.getByRole("button", { name: "Create my Vixi" }).click();
  // After a wait in line the start may already be done (or show as waking), so the "Creating" screen is checked only
  // when the sign-up went straight in.
  // "Creating" can also come first and turn into "queued" once the start request meets a full deployment, so
  // readyComposer keeps waiting through the queue too.
  const queued = await waitThroughQueue(page);
  if (!queued && await page.getByTestId("creating").isVisible()) {
    await expect(page.getByRole("heading", { name: "Creating your Vixi…" }).or(page.getByTestId("queued"))).toBeVisible();
    if (onCreating) await onCreating();
  }
  await readyComposer(page);
  return { email, password };
}

/** Signs up a fresh account through the UI (through "Creating your Vixi…"). Caller must sleepInstance() at the end. */
export async function signUp(page: Page, info: TestInfo, tag = "user", opts: { screenshotCreating?: boolean } = {}) {
  return signUpOn(page, `${tag}-${info.project.name}`, opts.screenshotCreating ? () => shot(page, "W6.2", "creating", info) : undefined);
}

/** Calls the control API as the signed-in browser user (tokens from the app's IndexedDB store). */
export async function apiAs<T = unknown>(page: Page, method: string, path: string, body?: unknown): Promise<{ status: number; body: T }> {
  return page.evaluate(async ({ method, path, body }) => {
    const rt = await (await fetch("/config.json")).json();
    const tokens: string | undefined = await new Promise((resolve) => {
      const req = indexedDB.open("hermes", 1);
      req.onsuccess = () => {
        try {
          const g = req.result.transaction("kv", "readonly").objectStore("kv").get("hermes.tokens");
          g.onsuccess = () => resolve(g.result as string | undefined);
          g.onerror = () => resolve(undefined);
        } catch { resolve(undefined); }
      };
      req.onerror = () => resolve(undefined);
    });
    const tok = tokens ? (JSON.parse(tokens) as { accessToken: string }).accessToken : "";
    const r = await fetch(`${rt.apiUrl}${path}`, {
      method, headers: { authorization: `Bearer ${tok}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await r.text();
    return { status: r.status, body: text ? JSON.parse(text) : null };
  }, { method, path, body }) as Promise<{ status: number; body: T }>;
}

/** Puts this user's instance to sleep (force) so live test runs don't fill the worker. */
export async function sleepInstance(page: Page) {
  if (page.url() === "about:blank") await page.goto("/config.json");
  let r = await apiAs(page, "POST", "/v1/instance/sleep", { force: true });
  if (r.status === 401) {
    // Access token expired: let the app refresh it, then retry.
    await page.goto("/app/devices");
    await page.waitForTimeout(3000);
    r = await apiAs(page, "POST", "/v1/instance/sleep", { force: true });
  }
  return r;
}

export async function mockPost(path: string, body: unknown) {
  const r = await fetch(`${API}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`${path} → ${r.status}`);
  return r.json();
}

/** Phones (and a collapsed sidebar): opens the sidebar drawer through the header toggle, unless it is open already. */
export async function openSidebar(page: Page) {
  const show = page.getByTestId("sidebar-show").filter({ visible: true });
  if (await show.count() === 0) return;
  if ((await show.first().getAttribute("aria-expanded")) === "false") await show.first().click();
  await expect(show.first()).toHaveAttribute("aria-expanded", "true");
  await page.waitForTimeout(400); // the drawer slides in; its rows are off screen until then
}

export async function gotoTab(page: Page, label: "Chat" | "Files" | "Connections" | "Payments" | "Devices" | "Settings") {
  await openSidebar(page);
  // Every section is a link in the rail (side.tsx AppRail), named by its label; the logo link is the way home.
  const nav = page.getByRole("navigation", { name: "App" }).filter({ visible: true });
  await nav.first().waitFor();
  if (label === "Chat") { await page.getByRole("link", { name: "Vixi AI", exact: true }).filter({ visible: true }).first().click(); return; }
  await nav.getByRole("link", { name: label, exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/app/${label.toLowerCase()}`)); // the page is there before the caller sets a hash or reads it
}

/** Open one Settings section (appearance, account, approvals, notifications, devices, connections, danger) through its URL hash. */
export async function settingsSection(page: Page, id: "appearance" | "account" | "approvals" | "spending" | "notifications" | "devices" | "connections" | "danger") {
  await page.evaluate((h) => { window.location.hash = h; }, id);
  await expect(page.getByTestId(`settings-pane-${id}`)).toBeVisible();
}

export async function signOut(page: Page) {
  await gotoTab(page, "Settings");
  await settingsSection(page, "account");
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/signin/);
}

/**
 * After "Create my Vixi" (or a wake): waits for "creating", or, when the deployment is at capacity, through the
 * "You're in line" screen until a spot frees up. Extends the running test's timeout by the queue allowance.
 * Returns whether the sign-up waited in line.
 */
export async function waitThroughQueue(page: Page): Promise<boolean> {
  const creating = page.getByTestId("creating");
  const queued = page.getByTestId("queued");
  await expect(creating.or(queued).first()).toBeVisible({ timeout: 30_000 });
  if (!(await queued.isVisible())) return false;
  await waitInLine(page);
  return true;
}

/** Page-level flag: the running test's timeout was already extended for this page's wait in line. */
const extendedFor = new WeakSet<Page>();

async function waitInLine(page: Page) {
  if (!extendedFor.has(page)) {
    extendedFor.add(page);
    try { test.info().setTimeout(test.info().timeout + QUEUE_TIMEOUT); } catch { /* worker fixture: its own timeout covers the queue */ }
  }
  await expect(page.getByTestId("queued")).toBeHidden({ timeout: QUEUE_TIMEOUT });
}

/** Waits for the chat to be usable. The first-run screen hides the composer, so Skip it when it shows. */
export async function readyComposer(page: Page) {
  const composer = page.getByLabel("Message Vixi");
  const skip = page.getByTestId("first-run-skip");
  const queued = page.getByTestId("queued");
  // A start (sign-up or wake) can land in the capacity queue at any point before the chat shows: wait through it.
  for (let round = 0; ; round++) {
    await expect.poll(async () => (await composer.isVisible()) || (await skip.isVisible()) || (await queued.isVisible()), { timeout: BOOT_TIMEOUT }).toBe(true);
    if (round >= 3 || !(await queued.isVisible())) break;
    await waitInLine(page);
  }
  if (!(await composer.isVisible())) await skip.click();
  await expect(composer).toBeVisible({ timeout: BOOT_TIMEOUT });
}
