// Settings: every section, the dialogs (password, delete account, sign out, report a problem), phone list + push.
export async function run({ page, shot, step, go, phone }) {
  const SECTIONS = ["appearance", "account", "approvals", "spending", "usage", "notifications", "calendar", "devices", "connections", "danger"];
  await step("list", async () => { await go("/app/settings"); await page.locator("[data-testid=settings-nav]").waitFor({ timeout: 20000 }); await page.waitForTimeout(600); await shot("s00-settings"); });
  for (const s of SECTIONS) await step(s, async () => {
    await go("/app/settings");
    await page.locator(`[data-testid=settings-nav-${s}]`).click();
    await page.locator(`[data-testid=settings-pane-${s}]`).waitFor({ timeout: 20000 });
    await page.waitForTimeout(900);
    await shot(`s10-${s}`, { fullPage: false });
    if (s === "approvals") {
      await page.locator("[data-testid=auto-group-everyday] > button").click(); await page.waitForTimeout(500);
      await page.locator("[data-testid=auto-group-everyday]").scrollIntoViewIfNeeded(); await page.waitForTimeout(300);
      await shot("s11-approvals-auto-open");
    }
    if (s === "spending") { await page.locator("[data-testid=route-preference]").scrollIntoViewIfNeeded(); await page.waitForTimeout(300); await shot("s11-spending-routes"); }
    if (s === "connections") { await page.locator("#vault-saved").scrollIntoViewIfNeeded(); await page.waitForTimeout(300); await shot("s11-connections-vault"); }
    if (s === "account") { await page.locator("#plan, #keep-awake").last().scrollIntoViewIfNeeded(); await page.waitForTimeout(300); await shot("s11-account-more"); }
  });
  await step("dialogs", async () => {
    await go("/app/settings#account");
    await page.locator("[data-testid=password-open]").click(); await page.waitForTimeout(500);
    await page.locator("[data-testid=password-new]").fill("abcdefgh"); await page.waitForTimeout(400);
    await shot("s20-dialog-password"); await page.keyboard.press("Escape"); await page.waitForTimeout(300);
    await page.locator("[data-testid=sign-out]").click(); await page.waitForTimeout(500);
    await shot("s21-dialog-signout"); await page.keyboard.press("Escape"); await page.waitForTimeout(300);
    await go("/app/settings#danger");
    await page.locator("[data-testid=delete-account]").click(); await page.waitForTimeout(500);
    await page.locator("#delete-email").fill("someone@example.com"); await shot("s22-dialog-delete"); await page.keyboard.press("Escape"); await page.waitForTimeout(300);
    await go("/app/settings#devices");
    await page.locator("[data-testid=report-problem]").click(); await page.waitForTimeout(500);
    await page.locator("#report-note").fill("The list jumped when I opened it."); await shot("s23-dialog-report");
    await page.locator("[data-testid=report-send]").click(); await page.waitForTimeout(1500); await shot("s24-dialog-report-sent");
  });
}
