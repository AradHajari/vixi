// Pages lane: sign up, sign in, reset, email code, validation errors and the "creating your Vixi" moment.
// Steps: signup, errors, code, signin, reset, sso, creating. Runs signed out (fresh browser).
export const signedOut = true;
export async function run({ page, shot, step, go, BASE }) {
  const stamp = Date.now();
  await step("signup", async () => {
    await go("/signup", 400); await shot("a0-signup-loading");
    await page.waitForTimeout(1400); await shot("a1-signup");
    await shot("a1-signup-full", { fullPage: true });
    await page.getByLabel("Name").fill("Test User");
    await page.getByLabel("Email").fill("test.user@example.com");
    await page.getByLabel("Password").fill("corr"); await page.waitForTimeout(300); await shot("a2-signup-rule-unmet");
    await page.getByLabel("Password").fill("correct-horse-42"); await page.waitForTimeout(400); await shot("a3-signup-rule-met");
    const pro = page.locator('[data-testid^="signup-plan-"]').nth(1);
    if (await pro.count()) { await pro.click(); await page.waitForTimeout(450); await shot("a4-signup-plan-paid", { fullPage: true }); await page.locator('[data-testid^="signup-plan-"]').first().click(); }
  });
  await step("errors", async () => {
    await go("/signup", 1500);
    await page.getByLabel("Name").fill("Test User");
    await page.getByLabel("Email").fill("name@example"); await page.getByLabel("Password").click(); await page.waitForTimeout(300);
    await shot("b1-error-email-blur");
    await page.getByLabel("Password").fill("correct-horse-42");
    await page.getByRole("button", { name: "Create my Vixi" }).click(); await page.waitForTimeout(500);
    await shot("b2-error-email-submit");
    await page.getByLabel("Email").fill("short.pw@example.com"); await page.getByLabel("Password").fill("abc");
    await page.locator("form").evaluate((f) => { f.noValidate = true; });
    await page.getByRole("button", { name: "Create my Vixi" }).click(); await page.waitForTimeout(900);
    await shot("b3-error-weak-password");
    await go("/signin", 1500);
    await page.getByRole("button", { name: "Sign in", exact: true }).click(); await page.waitForTimeout(400);
    await shot("b4-error-empty");
    await page.getByLabel("Email").fill("nobody@example.com"); await page.getByLabel("Password").fill("wrong-password-1");
    await page.getByRole("button", { name: "Sign in", exact: true }).click(); await page.waitForTimeout(1000);
    await shot("b5-error-wrong-password");
  });
  await step("code", async () => {
    await go("/signup", 1500);
    const tab = page.getByRole("button", { name: "Email code", exact: true });
    if (!(await tab.count())) { console.log("no email code on this server"); return; }
    await tab.click(); await page.waitForTimeout(450); await shot("c1-code-start");
    await page.getByLabel("Name").fill("Code User"); await page.getByLabel("Email").fill(`code${stamp}@example.com`);
    await page.getByRole("button", { name: "Email me a code" }).click(); await page.waitForTimeout(1000);
    await shot("c2-code-sent");
    await page.getByLabel("Code").fill("000000"); await page.getByRole("button", { name: "Create my Vixi" }).click(); await page.waitForTimeout(900);
    await shot("c3-code-wrong");
  });
  await step("signin", async () => { await go("/signin", 1600); await shot("s1-signin"); });
  await step("reset", async () => {
    await go("/signin", 1500);
    await page.getByTestId("forgot-password").click(); await page.waitForTimeout(450); await shot("r1-reset");
    await page.getByLabel("Email").fill(`reset${stamp}@example.com`);
    await page.getByRole("button", { name: "Email me a code" }).click(); await page.waitForTimeout(1000); await shot("r2-reset-code");
  });
  await step("sso", async () => { await go("/signin", 1500); await page.getByTestId("sso-start").click(); await page.waitForTimeout(450); await shot("s2-sso"); });
  await step("creating", async () => {
    await go("/signup", 1500);
    await page.getByLabel("Name").fill("Test User"); await page.getByLabel("Email").fill(`creating${stamp}@example.com`); await page.getByLabel("Password").fill("correct-horse-42");
    await page.getByRole("button", { name: "Create my Vixi" }).click();
    for (const [i, ms] of [[0, 250], [1, 700], [2, 1200], [3, 1500], [4, 2500]]) { await page.waitForTimeout(ms); await shot(`z${i}-creating`); }
  });
}
