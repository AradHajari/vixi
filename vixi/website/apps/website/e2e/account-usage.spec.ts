// The USAGE section of the account menu (sidebar, bottom). Control's /v1/coding/* and /v1/usage/plan are answered here.
import { evidenceDir } from "./evidence";
import { join } from "node:path";
import { homedir } from "node:os";
import { mkdirSync } from "node:fs";
import type { Page, Route, TestInfo } from "@playwright/test";
import { MOCK, expect, isMobile, openSidebar, test } from "./fixtures";

const DIR = process.env.SF_USAGE_SHOTS ?? evidenceDir("usage", join(homedir(), "dev/vixi-root/qa-archive/software-factory/round7/usage"));
mkdirSync(DIR, { recursive: true });
const inH = (h: number) => new Date(Date.now() + h * 3600_000).toISOString();
const NONE = { state: "ok", at: null, ms: null, message: null };
const mk = (id: string, o: Record<string, unknown> = {}) => ({ id, installed: true, version: "1.0", loggedIn: true, auth: "subscription", plan: null, connect: ["cli_login"], keySet: false, enabled: true, check: NONE, computerName: "MacBook Pro", installHint: null, ...o });
const use = (agent: string, source: string, windows: unknown[]) => ({ agent, plan: null, source, windows, session: null, week: null, month: null, byProject: [], syncedAt: null });
const ALL = [mk("hermes", { connect: ["none"] }), mk("claude-code"), mk("codex"), mk("opencode"), mk("cursor"), mk("antigravity")];
const USAGE = [
  use("claude-code", "provider", [{ window: "5h", utilization: 0.31, resetsAt: inH(2.17), status: "ok" }, { window: "7d", utilization: 0.77, resetsAt: inH(52), status: "ok" }]),
  use("codex", "provider", [{ window: "primary", utilization: 0.94, resetsAt: inH(30), status: "warning" }]),
  use("opencode", "counted", []), use("cursor", "none", []), use("antigravity", "none", []),
];
type Mode = "numbers" | "mixed" | "loading" | "none";

async function mock(page: Page, mode: Mode) {
  await page.route(/\/v1\/(coding\/(agents|usage)|usage\/plan)/, async (route: Route) => {
    const p = new URL(route.request().url()).pathname;
    if (mode === "loading") return;
    if (p.endsWith("/plan")) return route.fulfill({ json: { plan: "plus", planName: "Plus", scope: "plan", window: "day", limitUsd: 5, usedUsd: 1.6, fraction: 0.32, reached: false, resetsAt: inH(9.5), upgradeTo: "pro", policy: "", stopReason: null } });
    if (p.endsWith("/agents")) return route.fulfill({ json: { agents: mode === "none" ? [mk("hermes", { connect: ["none"] }), mk("claude-code", { loggedIn: false })] : mode === "mixed" ? ALL.filter((a) => ["hermes", "claude-code", "cursor", "antigravity"].includes(a.id)) : ALL.filter((a) => ["hermes", "claude-code", "codex"].includes(a.id)) } });
    return route.fulfill({ json: { agents: USAGE } });
  });
  if (mode === "none") await page.route(/\/v1\/usage\/plan/, (r) => r.fulfill({ json: { plan: "pro", planName: "Pro", scope: "organization", window: "day", limitUsd: null, usedUsd: 0, fraction: null, reached: false, resetsAt: null, upgradeTo: null, policy: "", stopReason: null } }));
}
async function openMenu(page: Page, info: TestInfo) {
  await page.goto("/app");
  if (isMobile(info)) {
    await expect(page.getByTestId("sidebar-show").filter({ visible: true }).first()).toBeVisible({ timeout: 20_000 });
    await openSidebar(page);
  }
  await page.getByTestId("account-button").filter({ visible: true }).click();
  await expect(page.getByTestId("account-menu")).toHaveAttribute("data-state", "open");
}
async function snap(page: Page, name: string, scheme: string, info: TestInfo) {
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(DIR, `${name}-${scheme}-${info.project.name}.png`) });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}

test.describe("account menu usage", () => {
  test.skip(!MOCK, "mock account");
  test.use({ allowConsole: [/status of (4|5)\d\d|http (4|5)\d\d/] });
  for (const scheme of ["light", "dark"] as const) {
    test(`numbers (${scheme})`, async ({ appPage: page }, info) => {
      await page.emulateMedia({ colorScheme: scheme }); await mock(page, "numbers"); await openMenu(page, info);
      await expect(page.getByTestId("account-usage-hermes")).toContainText("32%");
      await expect(page.getByTestId("account-usage-claude-code")).toContainText("77%");
      await expect(page.getByTestId("account-usage-claude-code")).toContainText("7-day");
      await expect(page.getByTestId("account-usage-claude-code")).toContainText("resets");
      await expect(page.getByTestId("account-usage-codex")).toHaveAttribute("data-tone", "danger");
      await expect(page.getByTestId("account-usage-claude-code")).toHaveAttribute("data-tone", "warn");
      await snap(page, "numbers", scheme, info);
      await page.getByTestId("account-usage-claude-code").click();   // a row opens Settings > Coding agents
      await expect(page).toHaveURL(/settings#agents/);
    });
    test(`mixed not reported (${scheme})`, async ({ appPage: page }, info) => {
      await page.emulateMedia({ colorScheme: scheme }); await mock(page, "mixed"); await openMenu(page, info);
      await expect(page.getByTestId("account-usage-cursor")).toContainText("Not reported");
      await expect(page.getByTestId("account-usage-antigravity")).toContainText("Not reported");
      await expect(page.getByTestId("account-usage-cursor").getByRole("progressbar")).toHaveCount(0);
      await snap(page, "mixed", scheme, info);
    });
    test(`loading (${scheme})`, async ({ appPage: page }, info) => {
      await page.emulateMedia({ colorScheme: scheme }); await mock(page, "loading"); await openMenu(page, info);
      await expect(page.getByTestId("account-usage-loading")).toBeVisible();
      // The menu never waits on the numbers: its own items are there while they load. (Settings left this menu for the
      // rail in the shell redesign, so the item checked is one the menu still has.)
      await expect(page.getByTestId("account-menu").getByRole("menuitem", { name: "Sign out" })).toBeVisible();
      await snap(page, "loading", scheme, info);
    });
    test(`nothing connected hides the section (${scheme})`, async ({ appPage: page }, info) => {
      await page.emulateMedia({ colorScheme: scheme }); await mock(page, "none"); await openMenu(page, info);
      await expect(page.getByTestId("account-usage")).toHaveCount(0);
      await snap(page, "none", scheme, info);
    });
  }
});
