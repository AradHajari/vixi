// Live browser (docs/BROWSER-VIEW.md) against the mock API's scripted browsing run: the workspace's Browser panel (a side
// panel on desktop, a sheet on phones; no separate pane, toggle or split view) with a tab strip, Vixi's cursor, a tab handed to the user that takes real input, a tab the agent closes, and Done.
import type { Page, TestInfo } from "@playwright/test";
import { BOOT_TIMEOUT, MOCK, expect, isMobile, test } from "./fixtures";

test.skip(!MOCK, "needs the scripted browser in the mock API");

async function browse(page: Page) {
  await page.goto("/app");
  await expect(page.getByLabel("Message Vixi")).toBeVisible({ timeout: BOOT_TIMEOUT });
  await page.getByLabel("Message Vixi").fill("please browse the web");
  await page.keyboard.press("Enter");
}

// The dock the person sees. On a phone the Live screens pane is a carousel that keeps every screen mounted (one
// BrowserDock per screen, the ones off screen aria-hidden), so the test id alone matches several copies: the dock is the
// one exposed to assistive tech ("Live browser" region), and everything else is looked up inside it.
const dock = (page: Page) => page.getByRole("region", { name: "Live browser" });
const tabs = (page: Page) => dock(page).getByTestId("browser-tab");
const tab = (page: Page, name: RegExp) => tabs(page).filter({ hasText: name });

// The side panel's Live view lists every screen (each cloud browser tab is one). On a computer it is a grid of tiles
// beside the chat and a tile opens as the full, interactive dock with that tab in front; on a phone it is a pager of
// screens, each already the dock, picked from its "All screens" tabs (live-pane.tsx).
async function openScreen(page: Page, info: TestInfo, title: string) {
  if (isMobile(info)) await page.getByRole("tablist", { name: "All screens" }).getByRole("tab", { name: `Show ${title}` }).click();
  else await page.getByTestId("browser-tile").filter({ hasText: title }).getByRole("button").click();
  await expect(dock(page)).toBeVisible({ timeout: 20_000 });
}

test.describe("live browser pane", () => {
  test("opens docked beside the chat with tabs, never over it", async ({ freshPage: page }, info) => {
    await browse(page);
    const live = page.getByRole("region", { name: "Live screens" }).filter({ visible: true });
    await expect(live).toBeVisible({ timeout: 20_000 });
    const chat = (await page.getByTestId("conversation").boundingBox())!;
    const pane = (await live.boundingBox())!;
    if (!isMobile(info)) await expect(page.getByTestId("browser-tile")).toHaveCount(3, { timeout: 20_000 }); // one tile per tab
    await openScreen(page, info, "Sign in — Airline");
    await expect(tabs(page)).toHaveCount(3, { timeout: 20_000 });
    if (isMobile(info)) {
      // On phones the workspace is a sheet over the chat (one surface, opened by the run itself, closed with its X).
      await expect(page.getByRole("dialog", { name: "Side panel" }).getByRole("region", { name: "Live browser" })).toBeVisible();
    } else {
      // The panel is a column beside the chat: it starts right of the chat's own content (the composer and the messages)
      // and covers none of it. The grey panel well reaches into the conversation section's outer gutter by design
      // (9e2c89a73), so the section's box is not the edge; what the person types into and reads is.
      void chat;
      const composer = (await page.getByTestId("composer-form").boundingBox())!;
      const msg = (await page.locator('li[data-role="user"]').last().boundingBox())!;
      expect(pane.x).toBeGreaterThanOrEqual(composer.x + composer.width - 1);
      expect(pane.x).toBeGreaterThanOrEqual(msg.x + msg.width - 1);
      await expect(page.getByLabel("Message Vixi")).toBeVisible();
      const hit = await page.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest('[data-testid="composer-form"]'), [composer.x + composer.width - 8, composer.y + composer.height / 2]);
      expect(hit, "the composer's right edge is not under the panel").toBe(true);
    }
    // A live picture arrives for the front tab.
    await expect(dock(page).getByTestId("browser-frame").locator("img")).toBeVisible();
  });

  test("handed-off tab: badge, real input, then Done tells the agent in chat", async ({ freshPage: page }, info) => {
    await browse(page);
    await openScreen(page, info, "Sign in — Airline");
    const handoff = dock(page).getByTestId("browser-handoff");
    await expect(handoff).toContainText("Vixi needs you", { timeout: 20_000 });
    await expect(handoff).toContainText("Please sign in to the airline");
    const frame = dock(page).getByTestId("browser-viewport").filter({ has: page.getByTestId("browser-handoff") }).getByTestId("browser-frame");
    await expect(frame.locator("img")).toBeVisible();
    await frame.click({ position: { x: 20, y: 20 } });
    await expect(tab(page, /1 input/)).toBeVisible();
    await page.keyboard.type("hi");
    await expect(tab(page, /3 inputs/)).toBeVisible();
    await handoff.getByRole("button", { name: "Done" }).click();
    await expect(page.getByTestId("user-text").filter({ hasText: "Done with the page." })).toBeVisible({ timeout: 20_000 });
    await expect(dock(page).getByTestId("browser-handoff")).toHaveCount(0);
  });

  test("the user can use any tab once the agent is not in it; a closed tab stays as Closed until dismissed", async ({ freshPage: page }, info) => {
    await browse(page);
    await openScreen(page, info, "Sign in — Airline");
    const flights = tab(page, /Flights/);
    await expect(flights).toBeVisible({ timeout: 20_000 });
    // A tab handed to the user comes to the front on its own; then pick the flights tab.
    await expect(dock(page).getByTestId("browser-handoff")).toBeVisible({ timeout: 20_000 });
    await flights.getByRole("tab").click();
    const view = dock(page).getByTestId("browser-viewport").filter({ hasText: "google.com/travel" });
    // While the agent acts the tab is read-only with an indicator and Vixi's cursor.
    await expect(view.getByTestId("browser-busy")).toBeVisible({ timeout: 20_000 });
    await expect(view.getByTestId("browser-cursor")).toBeVisible();
    await expect(view.getByTestId("browser-cursor")).toContainText("Vixi");
    await expect(view.getByTestId("browser-frame")).toHaveAttribute("data-interactive", "false");
    // Then it frees up and takes input.
    await expect(view.getByTestId("browser-busy")).toHaveCount(0, { timeout: 20_000 });
    await expect(view.getByTestId("browser-frame")).toHaveAttribute("data-interactive", "true");
    await view.getByTestId("browser-frame").click({ position: { x: 30, y: 30 } });
    await expect(tab(page, /Flights.*1 input/)).toBeVisible();
    // The hotels tab was closed by the agent: it stays, marked Closed, until dismissed.
    const hotels = tab(page, /Hotels/);
    await expect(hotels).toHaveAttribute("data-status", "closed", { timeout: 20_000 });
    await hotels.getByRole("tab").click();
    await expect(dock(page).getByTestId("browser-closed")).toBeVisible();
    await hotels.getByRole("button", { name: /^Close/ }).click();
    await expect(tabs(page)).toHaveCount(2);
  });

  test("close the workspace and reopen it from the header", async ({ freshPage: page }, info) => {
    await browse(page);
    await openScreen(page, info, "Sign in — Airline");
    await page.getByRole("button", { name: "Close side panel" }).filter({ visible: true }).click();
    // Desktop keeps the closed panel mounted but inert and aria-hidden; on phones the sheet unmounts (the side panel is display:none).
    // dock() only matches a dock exposed to assistive tech, so a closed, inert, aria-hidden panel does not count as open.
    const open = async () => (await dock(page).count()) > 0 && (await dock(page).first().isVisible());
    await expect.poll(open).toBe(false);
    await page.getByRole("button", { name: /^Side panel/ }).filter({ visible: true }).click();
    await expect.poll(open).toBe(true);
  });
});
