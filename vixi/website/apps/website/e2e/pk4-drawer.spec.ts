import { evidenceDir } from "./evidence";
import { mkdirSync } from "node:fs";
import { devices } from "@playwright/test";
import { BOOT_TIMEOUT, MOCK, expect, readyComposer, test, uniqueEmail } from "./fixtures";
const OUT = evidenceDir("PK4", "/Users/aradhajari/dev/hermes-ui-redesign/docs/qa/2026-10-29/ui/fixes/PK4/round3");
test.skip(!MOCK);
const devs = [
  { n: "iphone13", opts: devices["iPhone 13"] },
  { n: "pixel7", opts: devices["Pixel 7"] },
  { n: "w320", opts: { ...devices["iPhone SE"], viewport: { width: 320, height: 640 } } },
];
for (const d of devs) for (const th of ["light", "dark"]) {
  test(`pk4 drawer ${d.n} ${th}`, async ({ browser }, info) => {
    test.skip(info.project.name !== "desktop");
    test.setTimeout(120_000);
    mkdirSync(OUT, { recursive: true });
    const context = await browser.newContext({ ...d.opts, baseURL: info.project.use.baseURL });
    await context.addInitScript((t) => { try { localStorage.setItem("hermes:theme", t); } catch { /* */ } }, th);
    const page = await context.newPage();
    await page.goto("/signup");
    await page.getByLabel("Name").fill("Pk Four");
    await page.getByLabel("Email").fill(uniqueEmail("pk4d", info));
    await page.getByLabel("Password").fill("correct-horse-42");
    await page.getByRole("button", { name: /Create my Vixi/ }).click();
    await page.waitForURL((u) => u.pathname === "/app", { timeout: BOOT_TIMEOUT });
    await expect(page.getByTestId("first-run")).toBeVisible({ timeout: BOOT_TIMEOUT });
    await page.screenshot({ path: `${OUT}/onboarding-${d.n}-${th}.png` });
    await readyComposer(page);
    await page.screenshot({ path: `${OUT}/home-${d.n}-${th}.png` });
    await page.getByLabel("Message Vixi").fill("hello drawer");
    await page.getByLabel("Message Vixi").press("Enter");
    await page.waitForTimeout(3500);
    await page.getByRole("button", { name: /show sidebar/i }).first().click();
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${OUT}/drawer-${d.n}-${th}.png` });
    const row = page.getByTestId("sessions").locator("li").first();
    const rb = await row.locator(".side-chat").boundingBox();
    const more = row.getByRole("button", { name: /^more/i });
    const mb = await more.boundingBox();
    console.log("PK4 row", d.n, th, JSON.stringify({ rb, mb }));
    expect(rb!.height).toBeGreaterThanOrEqual(44);
    expect(mb).not.toBeNull(); // a 28 px .icon-btn-sm; its ::before extends the tap target to 44
    await more.tap();
    await page.waitForTimeout(400);
    await expect(page.getByRole("menuitem", { name: /rename/i })).toBeVisible();
    await page.screenshot({ path: `${OUT}/drawer-more-${d.n}-${th}.png` });
    await context.close();
  });
}

for (const th of ["light", "dark"]) {
  test(`pk4 desktop 1440 ${th}`, async ({ browser }, info) => {
    test.skip(info.project.name !== "desktop");
    test.setTimeout(120_000);
    mkdirSync(OUT, { recursive: true });
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, baseURL: info.project.use.baseURL });
    await context.addInitScript((t) => { try { localStorage.setItem("hermes:theme", t); } catch { /* */ } }, th);
    const page = await context.newPage();
    await page.goto("/signup");
    await page.getByLabel("Name").fill("Pk Four");
    await page.getByLabel("Email").fill(uniqueEmail("pk4w", info));
    await page.getByLabel("Password").fill("correct-horse-42");
    await page.getByRole("button", { name: /Create my Vixi/ }).click();
    await page.waitForURL((u) => u.pathname === "/app", { timeout: BOOT_TIMEOUT });
    await expect(page.getByTestId("first-run")).toBeVisible({ timeout: BOOT_TIMEOUT });
    await page.screenshot({ path: `${OUT}/onboarding-desk1440-${th}.png` });
    await readyComposer(page);
    await page.screenshot({ path: `${OUT}/home-desk1440-${th}.png` });
    await page.getByLabel("Message Vixi").fill("hello");
    await page.getByLabel("Message Vixi").press("Enter");
    await page.waitForTimeout(3500);
    await page.screenshot({ path: `${OUT}/chat-desk1440-${th}.png` });
    await context.close();
  });
}
