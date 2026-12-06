// Connections > AI subscriptions: the coding agents as the first group of the page, same cards as Settings > Coding agents.
// The control routes do not exist in the mock, so the spec answers /v1/coding/agents* itself.
import { join } from "node:path";
import { mkdirSync } from "node:fs";
import type { Page, Route, TestInfo } from "@playwright/test";
import { MOCK, expect, test } from "./fixtures";

const DIR = process.env.SF_E_SHOTS;
async function snap(page: Page, name: string, scheme: string, info: TestInfo) {
  if (!DIR) return;
  mkdirSync(DIR, { recursive: true });
  await page.waitForTimeout(700); // the group fades in
  await page.screenshot({ path: join(DIR, `${name}-${scheme}-${info.project.name}.png`), fullPage: false });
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
const USAGE = [{ agent: "claude-code", plan: "Max", source: "provider", windows: [{ window: "5h", utilization: 0.62, resetsAt: inH(2.4), status: "ok" }, { window: "7d", utilization: 0.88, resetsAt: inH(71), status: "warning" }], session: { tokens: 184000, costUsd: null }, week: { tokens: 6_400_000, costUsd: 41.2 }, month: null, byProject: [], syncedAt: new Date().toISOString() }];

async function mockAgents(page: Page, mode: "ready" | "empty" | "error" | "loading" = "ready") {
  const agents = structuredClone(AGENTS) as Array<Record<string, any>>;
  await page.route(/\/v1\/coding\/(agents|usage)/, async (route: Route) => {
    const u = new URL(route.request().url()); const m = route.request().method();
    if (mode === "loading") return;
    if (mode === "error") return route.fulfill({ status: 500, json: { error: { code: "internal", message: "boom" } } });
    if (u.pathname.endsWith("/usage")) return route.fulfill({ json: { agents: USAGE } });
    if (u.pathname.endsWith("/agents")) return route.fulfill({ json: { agents: mode === "empty" ? [] : agents } });
    const id = u.pathname.split("/")[4]; const a = agents.find((x) => x.id === id)!;
    if (u.pathname.endsWith("/connect")) { setTimeout(() => { a.loggedIn = true; a.auth = "subscription"; }, 3000); return route.fulfill({ json: { started: true } }); }
    if (u.pathname.endsWith("/check")) { await new Promise((r) => setTimeout(r, 700)); a.check = { state: "ok", at: new Date().toISOString(), ms: 1800, message: null }; return route.fulfill({ json: { ok: true, ms: 1800, message: null } }); }
    if (m === "PATCH") { a.enabled = JSON.parse(route.request().postData() ?? "{}").enabled; return route.fulfill({ json: {} }); }
    return route.fulfill({ status: 404, json: {} });
  });
}
const open = async (page: Page) => { await page.goto("/app/connections"); await expect(page.getByTestId("conn-ai")).toBeVisible(); };

test.describe("connections: AI subscriptions", () => {
  test.skip(!MOCK, "mock account");
  test.use({ allowConsole: [/status of (4|5)\d\d|boom|http 500 GET .*\/v1\/coding\//] });

  for (const scheme of ["light", "dark"] as const) {
    test(`first group, every state, no overflow (${scheme})`, async ({ appPage: page }, info) => {
      await page.emulateMedia({ colorScheme: scheme });
      await mockAgents(page);
      await open(page);
      // the group is above every other group on the page
      const order = await page.evaluate(() => [...document.querySelectorAll('[data-testid="connections"] > section')].map((s) => s.id));
      expect(order[0]).toBe("conn-ai");
      await expect(page.getByTestId("ai-claude-code")).toHaveAttribute("data-state", "working");
      await expect(page.getByTestId("ai-status-claude-code")).toContainText("Connected · Max plan");
      await expect(page.getByTestId("ai-codex")).toHaveAttribute("data-state", "needs_login");
      await expect(page.getByTestId("ai-status-codex")).toContainText("Installed, sign in");
      await expect(page.getByTestId("ai-opencode")).toHaveAttribute("data-state", "unverified");
      await expect(page.getByTestId("ai-cursor")).toHaveAttribute("data-state", "missing");
      await expect(page.getByTestId("ai-status-cursor")).toContainText("Not installed");
      await expect(page.getByTestId("ai-antigravity")).toHaveAttribute("data-state", "failed");
      await expect(page.getByTestId("ai-error-antigravity")).toContainText("Sign in again");
      // Six subscriptions since Gemini joined the list; the account's answer names five, so Gemini shows as a card too.
      await expect(page.getByTestId("ai-gemini")).toBeVisible();
      await expect(page.getByTestId("ai-count")).toContainText("3 of 6 connected");
      // connected first, then sign-in needed, then not installed
      const ids = await page.locator('[data-testid="ai-list"] > article').evaluateAll((els) => els.map((e) => e.getAttribute("data-testid")));
      expect(ids.indexOf("ai-claude-code")).toBeLessThan(ids.indexOf("ai-codex"));
      expect(ids.indexOf("ai-codex")).toBeLessThan(ids.indexOf("ai-cursor"));
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await snap(page, "ai-ready", scheme, info);
    });
  }

  test("connect, live test, green; key form; usage; switch off; how to install", async ({ appPage: page }, info) => {
    await mockAgents(page);
    await open(page);
    await page.getByTestId("ai-connect-codex").click();
    await expect(page.getByTestId("ai-connect-codex")).toBeDisabled();
    await snap(page, "ai-connecting", "light", info);
    await expect(page.getByTestId("ai-codex")).toHaveAttribute("data-state", "working", { timeout: 20_000 });
    await page.getByTestId("ai-test-opencode").click();
    await expect(page.getByTestId("ai-opencode")).toHaveAttribute("data-state", "working");
    await page.getByRole("switch", { name: "Let Vixi use Codex" }).click();
    await expect(page.getByTestId("ai-codex")).toHaveAttribute("data-state", "off");
    await page.getByTestId("ai-usage-toggle-claude-code").click();
    await expect(page.getByTestId("agent-window-claude-code-5h")).toContainText("62% used");
    await snap(page, "ai-usage", "light", info);
    await page.getByTestId("ai-install-cursor").click();
    await expect(page.getByTestId("ai-hint-cursor")).toContainText("curl https://cursor.com/install");
    await snap(page, "ai-install", "light", info);
  });

  test("API key: a web browser says where to add it", async ({ appPage: page }, info) => {
    await mockAgents(page);
    await open(page);
    await page.getByTestId("ai-codex").getByRole("button", { name: "Use an API key instead" }).click();
    await expect(page.getByTestId("agent-keydesktop-codex")).toBeVisible();
    await snap(page, "ai-key", "light", info);
  });

  test("no computer: every card says so, with a Pair a computer action", async ({ appPage: page }, info) => {
    await mockAgents(page, "empty");
    await open(page);
    for (const id of ["claude-code", "codex", "opencode", "cursor", "antigravity"]) {
      await expect(page.getByTestId(`ai-status-${id}`)).toContainText("Needs a computer");
      await expect(page.getByTestId(`ai-pair-${id}`)).toHaveAttribute("href", /\/app\/devices/);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await snap(page, "ai-nocomputer", "light", info);
  });

  test("search by name, Coding filter, other filters hide the group; loading and error", async ({ appPage: page }, info) => {
    await mockAgents(page);
    await open(page);
    await page.locator("#conn-search").fill("codex");
    await expect(page.getByTestId("ai-codex")).toBeVisible();
    await expect(page.getByTestId("ai-cursor")).toHaveCount(0);
    await page.locator("#conn-search").fill("");
    await page.getByTestId("conn-filter-messaging").click();
    await expect(page.getByTestId("conn-ai")).toHaveCount(0);
    await page.getByTestId("conn-filter-coding").click();
    await expect(page.getByTestId("conn-ai")).toBeVisible();
    for (const mode of ["error", "loading"] as const) {
      await page.unrouteAll({ behavior: "ignoreErrors" });
      await mockAgents(page, mode);
      await page.goto("/app/connections");
      await expect(page.getByTestId(mode === "error" ? "ai-error" : "ai-loading")).toBeVisible();
      await snap(page, `ai-${mode}`, "light", info);
    }
  });
});
