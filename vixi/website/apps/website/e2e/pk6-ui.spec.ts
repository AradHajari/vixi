// PK6: per-page web fixes (connect progress, work deep links, connect/browser states, chat header menu, welcome chips).
// Mock-only. Screenshots go to docs/qa/2026-10-29/ui/fixes/PK6 when PK6_SHOTS is set.
import { join } from "node:path";
import { mkdirSync } from "node:fs";
import type { Page, TestInfo } from "@playwright/test";
import { MOCK, expect, gotoTab, test } from "./fixtures";

const DIR = process.env.PK6_SHOTS;
async function snap(page: Page, name: string, info: TestInfo) {
  if (!DIR) return;
  mkdirSync(DIR, { recursive: true });
  await page.screenshot({ path: join(DIR, `${name}-${info.project.name}.png`) });
}

test.describe("PK6", () => {
  test.skip(!MOCK, "mock account");
  test.use({ allowConsole: [/status of 4\d\d/] });

  for (const scheme of ["light", "dark"] as const) {
    test(`connect/browser bad code is one centred state (${scheme})`, async ({ appPage: page }, info) => {
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto("/app/connect/browser?code=nope");
      const s = page.getByTestId("connect-invalid");
      await expect(s).toBeVisible();
      // The state's title is the shared Empty block's title line (a <p class="empty-title"> under the page's own h1
      // "Connections"), no longer a heading of its own.
      await expect(s.locator(".empty-title")).toHaveText(/expired|valid/);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(s.getByRole("link", { name: "Go to Connections" })).toHaveClass(/btn-primary/);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await snap(page, `connect-browser-invalid-${scheme}`, info);
    });
  }

  // Rewrites GET /v1/connections so GitHub is in a known state whatever the mock account did before.
  async function githubAs(page: Page, patch: Record<string, unknown>) {
    await page.route(/\/v1\/connections$/, async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      const res = await route.fetch();
      const list = (await res.json()) as Array<Record<string, unknown>>;
      await route.fulfill({ response: res, json: list.map((c) => (c.id === "github" ? { ...c, ...patch } : c)) });
    });
  }

  test("connecting: card reads Connecting with no Continue, the dialog owns Cancel", async ({ appPage: page }, info) => {
    await githubAs(page, { state: "not_connected", account: null });
    // Keep the sign-in pending so the wait dialog stays up (the mock would otherwise finish it at once).
    await page.context().route(/__mock\/oauth-connect/, (route) => route.fulfill({ contentType: "text/html", body: "<p>Sign in</p>" }));
    await page.route(/\/v1\/connections\/github\/poll$/, (route) => route.fulfill({ json: { state: "connecting" } }));
    await gotoTab(page, "Connections");
    const card = page.getByTestId("conn-github");
    await card.getByRole("button", { name: "Connect" }).click();
    const wait = page.getByTestId("oauth-wait");
    await expect(wait).toBeVisible();
    // Cancel sits in the dialog's footer, outside the waiting body (oauth-wait) since the connect flow became a Modal.
    await expect(page.getByRole("dialog").filter({ has: wait }).getByRole("button", { name: "Cancel" })).toBeVisible();
    await expect(card.getByTestId("conn-connecting")).toBeVisible();
    await expect(card.getByRole("button", { name: /Continue|Connect$/ })).toHaveCount(0);
    await snap(page, "connections-connecting", info);
  });

  for (const scheme of ["light", "dark"] as const) {
    test(`connected card with a very long account never overflows (${scheme})`, async ({ appPage: page }, info) => {
      await page.emulateMedia({ colorScheme: scheme });
      await githubAs(page, { state: "connected", account: "e2e-shared-w1-mobile-mvvac94b2c7f1d3a85e60b9@very-long-example-domain.example.com" });
      await gotoTab(page, "Connections");
      const card = page.getByTestId("conn-github");
      await expect(card.getByTestId("conn-state")).toBeVisible();
      const fits = await page.evaluate(() => {
        const w = window.innerWidth;
        const r = document.querySelector('[data-testid="conn-github"]')!.getBoundingClientRect();
        return document.documentElement.scrollWidth <= w && r.right <= w && r.left >= 0;
      });
      expect(fits).toBe(true);
      await snap(page, `connections-long-account-${scheme}`, info);
    });
  }

  test("work sub-routes without a workspace land on the one landing", async ({ appPage: page }, info) => {
    await page.goto("/app/work/spaces");
    await expect(page).toHaveURL(/\/app\/work$/);
    await expect(page.getByTestId("work-cta")).toBeVisible();
    await snap(page, "work-spaces-redirect", info);
  });

  test("chat header menu: Rename, Export, Delete", async ({ appPage: page }, info) => {
    const box = page.getByLabel("Message Vixi");
    await box.fill("hello");
    await box.press("Enter");
    await expect(page.getByTestId("conversation-menu")).toBeVisible({ timeout: 30_000 });
    await page.getByTestId("conversation-menu").click();
    await expect(page.getByTestId("menu-rename")).toBeVisible();
    await expect(page.getByTestId("export-pdf")).toBeVisible();
    await expect(page.getByTestId("menu-delete")).toBeVisible();
    await snap(page, "chat-header-menu", info);
  });
});
