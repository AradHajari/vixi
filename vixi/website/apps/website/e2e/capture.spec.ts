// Phone as camera (docs/education/CONTRACT.md §2.3, §3.4, §7): the laptop opens the QR sheet from the chat composer,
// a phone (second browser context, Chrome's fake camera) opens the QR link, takes 2 photos, adjusts a crop and sends;
// the photos stream into the sheet live and land in the composer as 2 attachment chips. Also: /c/* headers, closed
// and invalid links. Mock-only (needs the mock's capture routes and events).
import { devices, type Browser, type Page, type TestInfo } from "@playwright/test";
import { BOOT_TIMEOUT, MOCK, expect, shot, test } from "./fixtures";

test.use({ launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] } });

/** Opens the capture sheet where the user would: chat composer "+" → "Use phone camera". */
// The composer's attachment chips (composer-form > file-chip with data-state since the composer redesign; the old
// attachments > attachment list with data-status is gone). A new chat keeps unsent chips on purpose, so tests count new ones.
const composerChips = (page: Page) => page.getByTestId("composer-form").getByTestId("file-chip");

// The "laptop" side runs on a computer only: a touch screen takes its own photo, so its + menu has no "Use phone camera"
// (composer.tsx; chat-edu.spec.ts checks that on the phone). The phone side is a second, phone-sized context inside
// these tests, so it is still covered from the desktop project.
const LAPTOP_ONLY = "the QR hand-off to a phone camera is offered on a computer, not on a phone";

async function openSheet(page: Page) {
  await page.goto("/app");
  await expect(page.getByRole("textbox", { name: /^Message/ })).toBeVisible({ timeout: BOOT_TIMEOUT });   // the thread list is labelled "Messages" too
  await page.getByTestId("composer-plus").click();
  await page.getByTestId("use-phone-camera").click();
  const sheet = page.getByTestId("capture-sheet");
  await expect(sheet).toBeVisible();
  const qr = page.getByTestId("capture-qr");
  await expect(qr).toBeVisible();
  const url = await qr.getAttribute("data-qr");
  expect(url).toMatch(/\/c\/[A-Za-z0-9_-]{30,}$/);
  return url!;
}

async function phoneContext(browser: Browser) {
  const ctx = await browser.newContext({ ...devices["Pixel 7"], permissions: ["camera"] });
  return ctx;
}

async function setTheme(page: Page, theme: "light" | "dark") {
  await page.evaluate((t) => { localStorage.setItem("hermes:theme", t); document.documentElement.dataset.theme = t; }, theme);
}

async function bothThemes(page: Page, name: string, info: TestInfo) {
  for (const t of ["light", "dark"] as const) {
    await setTheme(page, t);
    await page.waitForTimeout(150);
    await shot(page, "L3", `capture-${name}-${t}`, info);
  }
}

test.describe("phone as camera", () => {
  test.skip(!MOCK, "needs the mock capture routes");
  test.describe.configure({ timeout: 180_000 });

  test("/c/* allows the camera, everything else doesn't", async ({ request }) => {
    const c = await request.get("/c/not-a-real-token");
    expect(c.headers()["permissions-policy"]).toContain("camera=(self)");
    expect(c.headers()["content-security-policy"]).toContain("img-src");
    const app = await request.get("/signin");
    expect(app.headers()["permissions-policy"]).toContain("camera=()");
    const aasa = await request.get("/.well-known/apple-app-site-association");
    expect(aasa.headers()["content-type"]).toContain("application/json");
    expect((await aasa.json()).applinks.details[0].components[0]["/"]).toBe("/c/*");
    const al = await request.get("/.well-known/assetlinks.json");
    expect((await al.json())[0].target.package_name).toBe("dev.tavix.app");
  });

  test("laptop QR → phone takes 2 pages → 2 attachments in the composer", async ({ appPage: page, browser, consoleErrors }, info) => {
    test.skip(!!info.project.use.isMobile, LAPTOP_ONLY);
    const url = await openSheet(page);
    const had = await composerChips(page).count();
    await expect(page.getByTestId("capture-count")).toHaveText("0 of 30 photos");
    await expect(page.getByTestId("capture-timer")).toHaveText(/^\d+:\d\d$/);
    await bothThemes(page, "sheet-waiting", info);

    const ctx = await phoneContext(browser);
    const phone = await ctx.newPage();
    // The closed (410) and made-up (404) links below fail on purpose.
    phone.on("console", (m) => { if (m.type() === "error" && !/status of (404|410)/.test(m.text())) consoleErrors.push(`phone: ${m.text()}`); });
    phone.on("pageerror", (e) => consoleErrors.push(`phone pageerror: ${e.message}`));
    // Hold the phone's "done" until the laptop has shown the live thumbnails (so the test sees both steps).
    let releaseDone!: () => void;
    const doneHeld = new Promise<void>((r) => { releaseDone = r; });
    await phone.route("**/v1/capture/t/*/done", async (route) => { await doneHeld; await route.continue(); });

    const resp = await phone.goto(url);
    expect(resp?.headers()["permissions-policy"]).toContain("camera=(self)");
    await expect(phone.getByTestId("capture-target")).toHaveText(/your chat/i);
    const shutter = phone.getByTestId("shutter");
    await expect(shutter).toBeEnabled({ timeout: 15_000 });
    await phone.waitForTimeout(600); // a detection pass on the fake camera
    await bothThemes(phone, "phone-viewfinder", info);

    await shutter.click();
    await expect(phone.getByTestId("strip-preview")).toContainText("1");
    await expect(shutter).toBeEnabled();
    await shutter.click();
    await expect(phone.getByTestId("strip-preview")).toContainText("2");
    await phone.getByTestId("capture-next").click();
    const pages = phone.getByTestId("page");
    await expect(pages).toHaveCount(2);
    await bothThemes(phone, "phone-pages", info);

    // Reorder, then adjust page 1's corners by hand.
    await phone.getByRole("button", { name: "Move page 1 right" }).click();
    await phone.getByRole("button", { name: "Adjust the corners of page 1" }).click();
    const editor = phone.getByTestId("corner-editor");
    await expect(editor).toBeVisible();
    const handle = editor.locator("circle[data-corner='0']");
    const box = (await handle.boundingBox())!;
    const before = await handle.getAttribute("cx");
    await phone.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await phone.mouse.down();
    await phone.mouse.move(box.x + box.width / 2 + 40, box.y + box.height / 2 + 40, { steps: 5 });
    await phone.mouse.up();
    expect(await handle.getAttribute("cx")).not.toBe(before);
    await shot(phone, "L3", "capture-phone-corners", info);
    await phone.getByTestId("corner-save").click();
    await expect(editor).toBeHidden();

    // Retake page 2.
    await phone.getByRole("button", { name: "Retake page 2" }).click();
    await expect(shutter).toBeEnabled();
    await shutter.click();
    await expect(pages).toHaveCount(2);

    await phone.getByTestId("capture-send").click();
    await shot(phone, "L3", "capture-phone-sending", info);

    // Laptop: both photos arrive live.
    await expect(page.getByTestId("capture-thumb")).toHaveCount(2, { timeout: 15_000 });
    await expect(page.getByTestId("capture-count")).toHaveText("2 of 30 photos");
    await expect(page.getByTestId("capture-thumb").first().locator("img")).toBeVisible();
    await bothThemes(page, "sheet-photos", info);
    await page.getByTestId("capture-done").click();
    releaseDone();

    await expect(page.getByTestId("capture-sheet")).toBeHidden({ timeout: 15_000 });
    const chips = composerChips(page);
    await expect(chips).toHaveCount(had + 2, { timeout: 15_000 });
    await expect(page.getByTestId("composer-form").locator('[data-testid="file-chip"]:not([data-state="done"])')).toHaveCount(0, { timeout: 15_000 });
    await shot(page, "L3", "capture-chat-chips", info);

    await expect(phone.getByTestId("capture-sent")).toBeVisible({ timeout: 15_000 });
    await expect(phone.getByRole("heading", { name: "Sent to your laptop" })).toBeVisible();
    await bothThemes(phone, "phone-sent", info);

    // A session ended on the laptop shows "Session ended" on the phone.
    const url2 = await openSheet(page);
    await page.getByTestId("capture-end").click();
    await expect(page.getByTestId("capture-sheet")).toBeHidden();
    await phone.goto(url2);
    await expect(phone.getByTestId("capture-gone")).toHaveAttribute("data-kind", "closed");
    await bothThemes(phone, "phone-closed", info);

    // A link that never existed.
    await phone.goto("/c/not-a-real-token-at-all");
    await expect(phone.getByTestId("capture-gone")).toHaveAttribute("data-kind", "invalid");
    await shot(phone, "L3", "capture-phone-invalid", info);
    await ctx.close();
  });

  test("no live camera → the OS camera fallback still works", async ({ appPage: page, browser }, info) => {
    test.skip(!!info.project.use.isMobile, LAPTOP_ONLY);
    const url = await openSheet(page);
    const had = await composerChips(page).count();
    const ctx = await phoneContext(browser);
    const phone = await ctx.newPage();
    await phone.addInitScript(() => { Object.defineProperty(navigator, "mediaDevices", { value: undefined, configurable: true }); });
    await phone.goto(url);
    await expect(phone.getByTestId("camera-fallback")).toBeVisible();
    const png = await page.evaluate(async () => {
      const c = document.createElement("canvas"); c.width = 300; c.height = 400;
      const g = c.getContext("2d")!; g.fillStyle = "#333"; g.fillRect(0, 0, 300, 400); g.fillStyle = "#fff"; g.fillRect(40, 50, 220, 300);
      return c.toDataURL("image/png").split(",")[1]!;
    });
    await phone.getByTestId("fallback-input").setInputFiles({ name: "page.png", mimeType: "image/png", buffer: Buffer.from(png, "base64") });
    await expect(phone.getByTestId("page")).toHaveCount(1);
    await phone.getByTestId("capture-send").click();
    await expect(phone.getByTestId("capture-sent")).toBeVisible();
    await expect(page.getByTestId("capture-sheet")).toBeHidden({ timeout: 15_000 });
    await expect(composerChips(page)).toHaveCount(had + 1, { timeout: 15_000 });
    await expect(page.getByTestId("composer-form").locator('[data-testid="file-chip"]:not([data-state="done"])')).toHaveCount(0, { timeout: 15_000 });
    await ctx.close();
  });
});
