// Your own browser (docs/BROWSER.md): Chrome/Safari connection dialogs, the one-click approve page the extension opens,
// and browser devices. Mock-only: pairing codes come from the mock's /__mock/pair (a real extension pairs on live).
import { BOOT_TIMEOUT, MOCK, expect, gotoTab, mockPost, newContext, shot, test } from "./fixtures";

const pair = (body: { name?: string; os?: string; expired?: boolean }) => mockPost("/__mock/pair", body) as Promise<{ code: string }>;

test.describe("your browser", () => {
  test.skip(!MOCK, "pairing codes come from the mock");
  test.describe.configure({ timeout: 150_000 });
  // An unknown/expired code is a 404 from /v1/nodes/pair/info or /approve (expected).
  test.use({ allowConsole: [/status of 404/] });

  test("connections: Chrome dialog (download, steps, code), connected, disconnect; Safari steps", async ({ appPage: page }, info) => {
    await gotoTab(page, "Connections");
    const card = page.getByTestId("conn-chrome");
    await expect(card).toHaveAttribute("data-state", "not_connected");
    await expect(card).toContainText("See and use your open tabs with your logins");
    await card.getByRole("button", { name: "Connect" }).click();
    const dlg = page.getByRole("dialog");
    await expect(dlg.getByRole("heading", { name: "Connect Chrome" })).toBeVisible();
    // The Web Store item is live: its button is the first step. The unpacked zip stays one disclosure away (any browser without the Web Store).
    await expect(dlg.getByTestId("chrome-store")).toHaveAttribute("href", "https://chromewebstore.google.com/detail/pglmjjagngiikclccijlmpebfnapdblj");
    await expect(dlg.getByTestId("chrome-steps")).toContainText("Add Vixi AI from the Chrome Web Store");
    await expect(dlg.getByTestId("chrome-steps")).not.toContainText("coming soon");
    await expect(dlg.getByTestId("chrome-manual-steps")).toBeHidden();
    await dlg.getByTestId("chrome-manual").getByText("Or install it by hand").click();
    await expect(dlg.getByTestId("chrome-download")).toHaveAttribute("href", "/dl/vixi-ai-chrome.zip");
    await expect(dlg.getByTestId("chrome-manual-steps")).toContainText("Load unpacked");
    await page.waitForTimeout(450); // the global details open transition (height 0.34 s) settles before the screenshot
    await shot(page, "BROWSER", "chrome-dialog", info);

    const { code } = await pair({ name: "Chrome on Test Mac", os: "chrome" });
    await dlg.getByLabel("Have a code?").fill(code.replace("-", "").toLowerCase());
    // A typed code names the device first (a confirm dialog) so a code read out by someone else cannot pair a stranger's browser.
    await dlg.getByRole("button", { name: "Approve" }).click();
    const confirm = page.getByRole("dialog", { name: /Allow the browser/ });
    await expect(confirm).toContainText("Chrome on Test Mac");
    await confirm.getByRole("button", { name: "Allow" }).click();
    await expect(dlg.getByTestId("browser-connected")).toContainText("Chrome on Test Mac");
    await expect(dlg.getByRole("heading", { name: "Chrome is connected" })).toBeVisible();
    await dlg.getByRole("button", { name: "Disconnect" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Disconnect" }).click();
    await expect(card).toHaveAttribute("data-state", "not_connected");

    await page.getByTestId("conn-safari").getByRole("button", { name: "Connect" }).click();
    const sd = page.getByRole("dialog");
    await expect(sd.getByTestId("safari-steps")).toContainText("Turn on Safari in the Vixi AI app");
    await expect(sd.getByTestId("safari-steps")).toContainText("Allow JavaScript from Apple Events");
    await expect(sd.getByTestId("safari-download")).toHaveAttribute("href", "/files/vixi-ai-mac.zip");
    await expect(sd.getByTestId("safari-steps")).not.toContainText("vixi-node");
    await expect(sd.locator("pre")).toHaveCount(0);
    await sd.getByRole("button", { name: "Not now" }).click();
  });

  test("connect page: Allow approves the code; Chrome connected; device shows as Chrome extension", async ({ appPage: page }, info) => {
    const { code } = await pair({ name: "Chrome on Test Mac", os: "chrome" });
    await page.goto(`/app/connect/browser?code=${code}&name=${encodeURIComponent("Chrome on Test Mac")}`);
    const box = page.getByTestId("connect-browser");
    await expect(box.getByRole("heading", { name: "Allow “Chrome on Test Mac” to use your browser?" })).toBeVisible();
    await expect(box).toContainText("You can pause or disconnect it any time from the extension");
    await shot(page, "BROWSER", "connect-page", info);
    await box.getByRole("button", { name: "Allow" }).click();
    await expect(page.getByTestId("connect-done")).toContainText("Chrome is connected.");
    await expect(page.getByTestId("connect-done")).toContainText("You can close this tab.");

    await page.getByRole("link", { name: "Go to Connections" }).click();
    await expect(page.getByTestId("conn-chrome")).toHaveAttribute("data-state", "connected");
    await expect(page.getByTestId("conn-chrome")).toContainText("Chrome on Test Mac");

    await gotoTab(page, "Devices");
    const row = page.locator('[data-testid="device-row"][data-platform="browser"]').filter({ hasText: "Chrome on Test Mac" });
    await expect(row).toContainText("Chrome extension");
    await shot(page, "BROWSER", "devices", info);
    // Leave the shared account clean for the other tests.
    await row.getByRole("button", { name: "Revoke" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Revoke" }).click();
    await expect(row).toHaveCount(0);
  });

  test("connect page: expired and invalid codes say how to get a new one", async ({ appPage: page }) => {
    const { code } = await pair({ name: "Chrome", os: "chrome", expired: true });
    await page.goto(`/app/connect/browser?code=${code}&name=Chrome`);
    await expect(page.getByTestId("connect-invalid")).toContainText("This code expired");
    await expect(page.getByTestId("connect-invalid")).toContainText("Get a new code from the extension");
    await page.goto("/app/connect/browser?code=nope");
    await expect(page.getByTestId("connect-invalid")).toBeVisible();
  });

  test("connect page signed out: sign in, then back to the same code", async ({ browser, account }, info) => {
    const { code } = await pair({ name: "Brave at work", os: "brave" });
    const ctx = await newContext(browser, info.project.use as Parameters<typeof newContext>[1]);
    const p = await ctx.newPage();
    await p.goto(`/app/connect/browser?code=${code}&name=Brave`);
    await expect(p).toHaveURL(/\/signin\?next=/);
    await p.getByLabel("Email").fill(account.email);
    await p.getByLabel("Password").fill(account.password);
    await p.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(p).toHaveURL(new RegExp(`/app/connect/browser\\?code=${code}`), { timeout: BOOT_TIMEOUT });
    await expect(p.getByRole("heading", { name: "Allow “Brave at work” to use your browser?" })).toBeVisible();
    await p.getByRole("button", { name: "Cancel" }).click();
    await expect(p.getByText("Nothing was connected")).toBeVisible();
    await ctx.close();
  });
});
