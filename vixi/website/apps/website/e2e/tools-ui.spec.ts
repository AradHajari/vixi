// APP-UI: the redesigned chat (docs/design/APP-UI.md) — tool groups, the live browser view in the workspace,
// formatting (LaTeX, code), attachments and the permission menu. Mock/live agnostic where the backend allows it;
// evidence screenshots land in evidence/APP-UI.
import type { Page } from "@playwright/test";
import { BOOT_TIMEOUT, LIVE, MOCK, REPLY_TIMEOUT, expect, isMobile, shot, test } from "./fixtures";

const assistant = (page: Page) => page.locator('li[data-role="assistant"]');
const BROWSER_PROMPT = MOCK
  ? "book a flight to lisbon"
  : "Use your own browser tool (not web search) to open https://example.com, then tell me the page's main heading.";
const MATH_PROMPT = MOCK
  ? "show me math formatting"
  : "Reply with the quadratic formula as a display LaTeX block ($$…$$), then a two-row markdown table of a and b values. Nothing else.";

async function newChat(page: Page) {
  await page.goto("/app");
  await expect(page.getByLabel("Message Vixi")).toBeVisible({ timeout: BOOT_TIMEOUT });
}
async function send(page: Page, text: string) {
  await page.getByLabel("Message Vixi").fill(text);
  await page.keyboard.press("Enter");
}

test.describe("app UI", () => {
  test.describe.configure({ timeout: REPLY_TIMEOUT * 2 + BOOT_TIMEOUT });
  // Live: instances without the files store answer the screenshot lookup (files/resolve) with one 404; the view
  // falls back to the page outline and stops asking.
  // The attachment chip asks for a thumbnail and treats the 404 "no_thumbnail" as normal (file-data.ts), on the mock too.
  test.use({ allowConsole: [/status of 404/] });

  test("browser steps: tool group, Watch → live browser view with URL, steps and replay", async ({ freshPage: page }, info) => {
    await newChat(page);
    await send(page, BROWSER_PROMPT);
    const reply = assistant(page).last();
    const group = reply.getByTestId("tool-group").filter({ has: page.getByTestId("watch-browser") }).first();
    await expect(group).toBeVisible({ timeout: REPLY_TIMEOUT });
    await group.getByTestId("watch-browser").click();
    const dock = page.locator('aside[aria-label="Side panel"], [role="dialog"][aria-label="Side panel"]').filter({ visible: true }).first();
    await expect(dock).toBeVisible();
    await expect(dock.getByLabel("Browser steps")).toBeVisible();
    await shot(page, "APP-UI", "browser-live", info);
    await expect(reply).toHaveAttribute("data-status", "done", { timeout: REPLY_TIMEOUT });
    await expect(dock).toContainText(MOCK ? "google.com" : "example.com", { timeout: 15_000 });
    // Every step is listed; selecting the first one moves the view there.
    const steps = dock.getByLabel("Browser steps").getByRole("button");
    expect(await steps.count()).toBeGreaterThan(MOCK ? 4 : 0);
    await steps.first().click();
    await shot(page, "APP-UI", "browser-step1", info);
    if (isMobile(info)) await page.keyboard.press("Escape");
    // The group expands into rows; a browser row shows the mini browser and links to the view.
    await group.getByRole("button", { expanded: false }).first().click();
    await expect(group.getByTestId("tool-pill").first()).toBeVisible();
    await shot(page, "APP-UI", "browser-rows", info);
  });

  test("formatting: display LaTeX via KaTeX, tables, code with copy", async ({ freshPage: page }, info) => {
    await newChat(page);
    await send(page, MATH_PROMPT);
    const reply = assistant(page).last();
    await expect(reply).toHaveAttribute("data-status", "done", { timeout: REPLY_TIMEOUT });
    await expect(reply.locator(".katex-display, .katex").first()).toBeVisible();
    await expect(reply.locator("table").first()).toBeVisible();
    if (MOCK) {
      await expect(reply.locator("pre code").first()).toContainText("quad");
      await expect(reply.getByRole("button", { name: /copy/i }).first()).toBeAttached();
    }
    await shot(page, "APP-UI", "formatting", info, { fullPage: true });
  });

  test("attachments: pick an image, it uploads, sends and shows on the bubble", async ({ freshPage: page }, info) => {
    test.skip(LIVE, "files store ships with the files branch (not on staging yet)");
    await newChat(page);
    // 1×1 PNG
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
    await page.getByTestId("composer-image-input").setInputFiles({ name: "dot.png", mimeType: "image/png", buffer: png });
    const chip = page.getByTestId("composer-form").getByTestId("file-chip");
    await expect(chip).toBeVisible();
    await expect(page.getByRole("button", { name: "Send" })).toBeEnabled({ timeout: 15_000 });
    await shot(page, "APP-UI", "attach-chip", info);
    await send(page, "What is in this image?");
    await expect(page.locator('li[data-role="user"]').last().getByTestId("file-chip").or(page.locator('li[data-role="user"]').last().locator("img")).first()).toBeVisible();
    await expect(assistant(page).last()).toHaveAttribute("data-status", "done", { timeout: REPLY_TIMEOUT });
    await shot(page, "APP-UI", "attach-sent", info);
  });

  test("permission menu: one Ask / Smart / Auto control, from the composer", async ({ freshPage: page }, info) => {
    await newChat(page);
    const pill = page.getByTestId("approval-mode");
    await expect(pill).toBeVisible();
    await pill.click();
    const menu = page.getByRole("menu").filter({ has: page.getByRole("radiogroup", { name: "Approval mode" }) }); // the account menu is in the page too
    await expect(menu).toBeVisible();
    await expect(menu.getByRole("radiogroup", { name: "Approval mode" }).getByRole("radio")).toHaveText(["Ask", "Smart", "Auto"]);
    await expect(menu.getByRole("radio", { name: "Auto" })).toBeChecked(); // new accounts start in Auto
    await shot(page, "APP-UI", "permission-menu", info);
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
  });
});
