// Settings > Coding agents and subscriptions. The control routes do not exist in the mock, so the spec answers /v1/coding/agents* itself.
import { join } from "node:path";
import { mkdirSync } from "node:fs";
import type { Page, Route, TestInfo } from "@playwright/test";
import { MOCK, expect, test } from "./fixtures";

const DIR = process.env.SF_E_SHOTS;
async function snap(page: Page, name: string, scheme: string, info: TestInfo) {
  if (!DIR) return;
  mkdirSync(DIR, { recursive: true });
  await page.screenshot({ path: join(DIR, `${name}-${scheme}-${info.project.name}.png`), fullPage: true });
}

const NONE = { state: "never", at: null, ms: null, message: null };
const mk = (id: string, o: Record<string, unknown>) => ({ id, installed: true, version: "1.0.0", loggedIn: true, auth: "subscription", plan: null, connect: ["cli_login", "api_key"], keySet: false, enabled: true, check: NONE, computerName: "MacBook Pro", installHint: null, ...o });
const AGENTS = [
  mk("hermes", { version: null, connect: ["none"], computerName: null, check: { state: "ok", at: "2026-11-23T12:00:00Z", ms: 1400, message: null } }),
  mk("claude-code", { version: "2.1.4", plan: "Max", check: { state: "ok", at: "2026-11-23T12:00:00Z", ms: 2300, message: null } }),
  mk("codex", { version: "0.6.1", loggedIn: false, auth: null }),
  mk("opencode", { version: "0.9.2", auth: "api_key", keySet: true, connect: ["api_key"] }),
  mk("cursor", { installed: false, version: null, loggedIn: false, auth: null, installHint: "curl https://cursor.com/install -fsS | bash" }),
  mk("antigravity", { version: "1.2.0", check: { state: "failed", at: "2026-11-23T12:00:00Z", ms: null, message: "Antigravity didn’t answer. Sign in again, then press Test." } }),
];
const inH = (h: number) => new Date(Date.now() + h * 3600_000).toISOString();
const USAGE = [
  { agent: "claude-code", plan: "Max", source: "provider", windows: [{ window: "5h", utilization: 0.62, resetsAt: inH(2.4), status: "ok" }, { window: "7d", utilization: 0.88, resetsAt: inH(71), status: "warning" }], session: { tokens: 184000, costUsd: null }, week: { tokens: 6_400_000, costUsd: 41.2 }, month: { tokens: 21_000_000, costUsd: null }, byProject: [{ projectId: "p1", name: "storefront", tokens: 5_100_000, costUsd: 33 }, { projectId: "p2", name: "data-scripts", tokens: 1_300_000, costUsd: null }], syncedAt: new Date().toISOString() },
  { agent: "opencode", plan: null, source: "counted", windows: [], session: null, week: null, month: { tokens: 91000, costUsd: null }, byProject: [], syncedAt: null },
];

async function mockAgents(page: Page, mode: "ready" | "empty" | "error" | "loading" = "ready") {
  const agents = structuredClone(AGENTS) as Array<Record<string, any>>;
  await page.route(/\/v1\/coding\/(agents|usage)/, async (route: Route) => {
    const u = new URL(route.request().url()); const m = route.request().method();
    if (mode === "loading") return; // never answers
    if (mode === "error") return route.fulfill({ status: 500, json: { error: { code: "internal", message: "boom" } } });
    if (u.pathname.endsWith("/usage")) return route.fulfill({ json: { agents: USAGE } });
    if (u.pathname.endsWith("/agents")) return route.fulfill({ json: { agents: mode === "empty" ? [] : agents } });
    const id = u.pathname.split("/")[4]; const a = agents.find((x) => x.id === id)!;
    if (u.pathname.endsWith("/connect")) { setTimeout(() => { a.loggedIn = true; a.auth = "subscription"; }, 3000); return route.fulfill({ json: { started: true } }); }
    if (u.pathname.endsWith("/check")) {
      await new Promise((r) => setTimeout(r, 900));
      if (a.badKey) return route.fulfill({ json: { ok: false, ms: null, message: "Codex rejected that key. Check it in your OpenAI account and paste it again." } });
      a.check = { state: "ok", at: new Date().toISOString(), ms: 1800, message: null };
      return route.fulfill({ json: { ok: true, ms: 1800, message: null } });
    }
    if (u.pathname.endsWith("/key")) {
      if (m === "PUT") { a.badKey = JSON.parse(route.request().postData() ?? "{}").key === "bad"; a.keySet = true; a.auth = "api_key"; } else { a.keySet = false; a.badKey = false; a.auth = null; }
      return route.fulfill({ json: {} });
    }
    if (m === "PATCH") { a.enabled = JSON.parse(route.request().postData() ?? "{}").enabled; return route.fulfill({ json: {} }); }
    return route.fulfill({ status: 404, json: {} });
  });
}

async function openAgents(page: Page) {
  await page.goto("/app/settings#agents");
  await expect(page.getByTestId("settings-pane-agents")).toBeVisible();
}

test.describe("coding agents settings", () => {
  test.skip(!MOCK, "mock account");
  test.use({ allowConsole: [/status of (4|5)\d\d|boom|http 500 GET .*\/v1\/coding\//] });

  for (const scheme of ["light", "dark"] as const) {
    test(`ready state, usage, no overflow (${scheme})`, async ({ appPage: page }, info) => {
      await page.emulateMedia({ colorScheme: scheme });
      await mockAgents(page);
      await openAgents(page);
      await expect(page.getByTestId("agent-card-claude-code")).toHaveAttribute("data-state", "working");
      await expect(page.getByTestId("agent-card-codex")).toHaveAttribute("data-state", "needs_login");
      await expect(page.getByTestId("agent-card-opencode")).toHaveAttribute("data-state", "unverified"); // key set but never tested: not green
      await expect(page.getByTestId("agent-card-cursor")).toHaveAttribute("data-state", "missing");
      await expect(page.getByTestId("agent-card-antigravity")).toHaveAttribute("data-state", "failed");
      await expect(page.getByTestId("agent-error-antigravity")).toContainText("Sign in again");
      await page.getByTestId("agent-usage-toggle-claude-code").click();
      await expect(page.getByTestId("agent-window-claude-code-5h")).toContainText("62% used");
      await expect(page.getByTestId("agent-window-claude-code-7d")).toContainText("resets in");
      await page.getByTestId("agent-usage-toggle-opencode").click();
      await expect(page.getByTestId("agent-notreported-opencode")).toContainText("doesn’t report");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await snap(page, "ready", scheme, info);
    });
  }

  test("connect, live test, then green; toggle off; key verify", async ({ appPage: page }, info) => {
    await mockAgents(page);
    await openAgents(page);
    await page.getByTestId("agent-connect-codex").click();
    await expect(page.getByTestId("agent-connect-codex")).toContainText("Waiting");
    await snap(page, "connecting", "light", info);
    await expect(page.getByTestId("agent-card-codex")).toHaveAttribute("data-state", "checking", { timeout: 15_000 });
    await snap(page, "checking", "light", info);
    await expect(page.getByTestId("agent-card-codex")).toHaveAttribute("data-state", "working", { timeout: 15_000 });
    await page.getByTestId("agent-test-opencode").click();
    await expect(page.getByTestId("agent-card-opencode")).toHaveAttribute("data-state", "working");
    await page.getByRole("switch", { name: "Let Vixi use Codex" }).click();
    await expect(page.getByTestId("agent-card-codex")).toHaveAttribute("data-state", "off");
    await page.getByTestId("agent-test-antigravity").click();
    await expect(page.getByTestId("agent-card-antigravity")).toHaveAttribute("data-state", "working");
  });

  // Since de48cf55d an API key never goes through the browser: control refuses it (409) and only the desktop app takes it,
  // into the computer's Keychain (agents/api.ts withHostKeys). On the web "Use an API key" says where to add it instead of
  // showing a key field, and nothing is sent. (The bad-key / good-key verify flow lives in the desktop host now.)
  test("API key on the web: no key field, it points to the desktop app, nothing is sent", async ({ appPage: page }, info) => {
    await mockAgents(page);
    const keyWrites: string[] = [];
    page.on("request", (r) => { if (/\/v1\/coding\/agents\/[^/]+\/key/.test(r.url()) && r.method() !== "GET") keyWrites.push(`${r.method()} ${r.url()}`); });
    await openAgents(page);
    await page.getByTestId("agent-usekey-codex").click();
    const note = page.getByTestId("agent-keydesktop-codex");
    await expect(note).toBeVisible();
    await expect(note.getByRole("status")).toContainText("API keys are saved on your computer, not in the browser");
    await expect(note.getByTestId("agent-opendesktop-codex")).toBeVisible();
    await expect(page.getByLabel("API key")).toHaveCount(0);
    await expect(page.locator('input[type="password"]')).toHaveCount(0);
    await snap(page, "key-desktop-only", "light", info);
    await note.getByRole("button", { name: "Cancel" }).click();
    await expect(note).toHaveCount(0);
    await expect(page.getByTestId("agent-card-codex")).toHaveAttribute("data-state", "needs_login");
    expect(keyWrites).toEqual([]);
  });

  test("empty, loading and error states", async ({ appPage: page }, info) => {
    for (const mode of ["empty", "error", "loading"] as const) {
      await page.unrouteAll({ behavior: "ignoreErrors" });
      await mockAgents(page, mode);
      await openAgents(page);
      await expect(page.getByTestId(mode === "empty" ? "agents-empty" : mode === "error" ? "agents-error" : "agents-loading")).toBeVisible();
      await snap(page, mode, "light", info);
      await page.goto("/app");
    }
  });
});
