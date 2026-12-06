// Pages lane: Devices page (empty, with computers, dialogs) and the live screen tiles + pane in a chat.
// Steps: empty, list, live. Computers are seeded through the mock's /__mock/computer/* routes.
// Signs up by itself (signedOut) so the Devices steps do not depend on the chat screen loading.
export const signedOut = true;
export async function run({ page, shot, step, go, API, email, password, phone, BASE }) {
  await page.goto(BASE + "/signup"); await page.waitForTimeout(1200);
  await page.getByLabel("Name").fill("Test User"); await page.getByLabel("Email").fill(email); await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Create my Vixi" }).click();
  await page.waitForTimeout(6000);
  const mock = (path, body) => fetch(API + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, ...body }) }).then((r) => r.json());
  await step("empty", async () => {
    await go("/app/devices");
    await shot("d0-devices-empty", { fullPage: true });
    await shot("d0-devices-empty-top");
  });
  let mac;
  await step("list", async () => {
    mac = await mock("/__mock/computer/seed", { name: "Arad's MacBook Pro", os: "macos" });
    await mock("/__mock/computer/seed", { name: "Studio PC", os: "windows", online: false });
    await mock("/__mock/computer/seed", { name: "Build box", os: "linux" });
    await go("/app/devices", 2200);
    await shot("d1-devices-list", { fullPage: true });
    await shot("d1-devices-list-top");
    const toggle = page.locator("[data-testid='pair-code-fallback'] button[aria-expanded]");
    await toggle.scrollIntoViewIfNeeded(); await toggle.click(); await page.waitForTimeout(450);
    await page.locator("#node-code").fill("ABCD-2345");
    await shot("d2-devices-code");
    await page.getByRole("button", { name: "Approve" }).click(); await page.waitForTimeout(900);
    await shot("d2b-devices-code-error");
    const stop = page.getByTestId("computer-stop").first();
    if (await stop.count()) { await stop.scrollIntoViewIfNeeded(); await stop.click(); await page.waitForTimeout(500); await shot("d3-devices-stop-modal"); await page.keyboard.press("Escape"); await page.waitForTimeout(300); }
    const row = page.getByTestId("device-row").first();
    await row.scrollIntoViewIfNeeded(); await row.getByRole("button", { name: /sign out|revoke/i }).click(); await page.waitForTimeout(500);
    await shot("d4-devices-revoke-modal"); await page.keyboard.press("Escape"); await page.waitForTimeout(300);
    await page.getByTestId("phone-toggle").click(); await page.getByTestId("phone-qr").scrollIntoViewIfNeeded(); await page.waitForTimeout(300);
    await shot("d5-devices-phone");
  });
  await step("live", async () => {
    mac ??= await mock("/__mock/computer/seed", { name: "Arad's MacBook Pro", os: "macos" });
    await go("/app", 1500);
    for (let i = 0; i < 8 && !(await page.getByLabel("Message Vixi").isVisible()); i++) { const b = page.getByRole("button", { name: /skip|not now|maybe later|done/i }).first(); if (await b.count()) await b.click().catch(() => {}); await page.waitForTimeout(700); }
    await page.getByTestId("device-pill").click(); await page.waitForTimeout(500);
    for (const t of await page.getByTestId("device-toggle").all()) { await t.click(); await page.waitForTimeout(350); }
    await shot("l0-device-menu");
    await page.keyboard.press("Escape"); await page.waitForTimeout(250);
    await page.getByLabel("Message Vixi").fill("how much disk is on my mac"); await page.keyboard.press("Enter");
    await page.waitForTimeout(2500);
    await shot("l1-chat-chips");
    const chip = page.locator(phone ? '[data-testid="device-chips-compact"]' : '[data-testid="device-chip"]').first();
    if (await chip.count()) { await chip.click(); await page.waitForTimeout(1600); await shot("l2-live-pane"); }
    const back = page.getByTestId("live-back");
    if (await back.count()) { await back.click(); await page.waitForTimeout(700); await shot("l3-live-grid"); }
    const tile = page.locator('[data-testid="screen-tile"][data-clickable]').first();
    if (await tile.count()) { await tile.click(); await page.waitForTimeout(160); await shot("l4-live-opening"); await page.waitForTimeout(700); await shot("l5-live-focus"); }
    const full = page.getByTestId("live-fullscreen").first();
    if (await full.count()) { await full.click(); await page.waitForTimeout(700); await shot("l6-live-full"); await page.keyboard.press("Escape"); }
  });
}
