// W6.2: sign up / sign in (same accounts as the apps) + first-run "Creating your Vixi…" + waking.
// Mock/live agnostic; creates its own data.
import { BOOT_TIMEOUT, REPLY_TIMEOUT, expect, gotoTab, isMobile, openSidebar, readyComposer, settingsSection, shot, signOut, signUp, sleepInstance, test, uniqueEmail } from "./fixtures";

test.describe("auth", () => {
  test("sign up → creating → chat → sign out → sign in keeps history", async ({ page }, info) => {
    test.setTimeout(BOOT_TIMEOUT + REPLY_TIMEOUT + 60_000);
    await page.goto("/signup");
    await shot(page, "W6.2", "signup", info);
    const { email, password } = await signUp(page, info, "flow", { screenshotCreating: true });
    await expect(page.getByRole("heading", { name: "What should Vixi do?" })).toBeVisible();
    await shot(page, "W6.2", "app-first-open", info);

    const marker = `zebra-${Date.now().toString(36)}`;
    await page.getByLabel("Message Vixi").fill(`Remember this word: ${marker}. Reply with just "OK".`);
    await page.keyboard.press("Enter");
    await expect(page.locator('li[data-role="assistant"]').last()).toHaveAttribute("data-status", "done", { timeout: REPLY_TIMEOUT });

    await gotoTab(page, "Settings");
    await settingsSection(page, "account");
    await expect(page.getByTestId("account-name")).toHaveText("Test User");
    await signOut(page);
    await page.goto("/app");
    await expect(page).toHaveURL(/\/signin/);

    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(password);
    await shot(page, "W6.2", "signin", info);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByLabel("Message Vixi")).toBeVisible({ timeout: BOOT_TIMEOUT });
    await expect(page).toHaveURL(/\/app/);

    if (isMobile(info)) await openSidebar(page);
    const sessions = page.getByTestId("sessions").filter({ visible: true });
    await sessions.locator("li").first().getByRole("button").first().click();
    await expect(page.locator('li[data-role="user"]').first()).toContainText(marker, { timeout: 30_000 });
    await expect(page.locator('li[data-role="assistant"]').first().getByTestId("assistant-text")).not.toBeEmpty();
    await sleepInstance(page);
  });

  test("wrong password shows an error", async ({ page }, info) => {
    await page.goto("/signin");
    await page.getByLabel("Email").fill(uniqueEmail("nobody", info));
    await page.getByLabel("Password").fill("wrong-password");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByRole("alert").filter({ hasText: /don.t match/i })).toBeVisible();
    await expect(page.getByLabel("Password")).toHaveAttribute("aria-invalid", "true");
    await shot(page, "W6.2", "signin-error", info);
  });

  test("an email without a full domain gets a plain answer, with no request sent", async ({ page }, info) => {
    await page.goto("/signup");
    await expect(page.getByRole("button", { name: "Create my Vixi" })).toBeEnabled();
    let started = 0;
    await page.route("**/v1/auth/**", (route) => { started++; return route.continue(); });
    await page.getByLabel("Name").fill("QA");
    await page.getByLabel("Email").fill(`qa-${Date.now().toString(36)}@example`);
    await page.getByLabel("Password").fill("a-long-enough-password");
    await page.getByRole("button", { name: "Create my Vixi" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "Enter a full email address, like name@example.com." })).toBeVisible();
    await expect(page.getByLabel("Email")).toHaveAttribute("aria-invalid", "true");
    expect(started).toBe(0);
    await page.getByLabel("Email").pressSequentially(".com");
    await expect(page.getByRole("alert").filter({ hasText: "Enter a full email address" })).toHaveCount(0);
    await expect(page.getByLabel("Email")).not.toHaveAttribute("aria-invalid", "true");
    await shot(page, "W6.2", "signup-invalid-email", info);
  });

  test("signed-out /app redirects to sign in with next", async ({ page }) => {
    await page.goto("/app/settings");
    await expect(page).toHaveURL(/\/signin\?next=%2Fapp%2Fsettings/);
  });

  test("email code sign-up (when enabled and the server echoes codes)", async ({ page }, info) => {
    test.setTimeout(BOOT_TIMEOUT + 100_000);
    await page.goto("/signup");
    await expect(page.getByRole("button", { name: "Create my Vixi" })).toBeEnabled();
    const tab = page.getByRole("button", { name: "Email code", exact: true });
    test.skip(!(await tab.isVisible()), "email code disabled (/v1/config features.magicLinkEmail=false)");
    // Staging echoes codes only to requests carrying the dev key (env only; never logged or committed).
    const devKey = process.env.E2E_DEV_KEY;
    if (devKey) {
      await page.route("**/v1/auth/magic/start", (route) => route.continue({ headers: { ...route.request().headers(), "x-hermes-dev-key": devKey } }));
    }
    await tab.click();
    await page.getByLabel("Name").fill("Code User");
    await page.getByLabel("Email").fill(uniqueEmail("code", info));
    await page.getByRole("button", { name: "Email me a code" }).click();
    await expect(page.getByLabel("Code")).toBeVisible();
    const dev = page.getByTestId("dev-code");
    test.skip(!(await dev.isVisible()), "server does not echo codes (MAGIC_DEV_ECHO off)");
    const first = (await dev.locator("span").textContent())!.trim();
    await shot(page, "W6.2", "email-code", info);

    // Tapping the selected "Email code" again is a no-op: the code step (and its code) stay, nothing is re-sent.
    await tab.click();
    await expect(page.getByLabel("Code")).toBeVisible();
    await expect(dev.locator("span")).toHaveText(first);
    // Password and back keeps the code step and what was typed so far, without a second email.
    await page.getByLabel("Code").fill(first.slice(0, 2));
    await page.getByRole("button", { name: "Password", exact: true }).click();
    await expect(page.getByLabel("Code")).toBeHidden();
    await tab.click();
    await expect(page.getByLabel("Code")).toHaveValue(first.slice(0, 2));
    await expect(dev.locator("span")).toHaveText(first);

    // "Send a new code" rests for half a minute after a send (it shows the time left), then sends a fresh one.
    await expect(page.getByTestId("code-resend")).toBeDisabled();
    await expect(page.getByTestId("code-wait")).toBeVisible();
    await expect(page.getByTestId("code-resend")).toBeEnabled({ timeout: 40_000 });
    await page.getByTestId("code-resend").click();
    await expect(page.getByTestId("code-resent")).toBeVisible();
    await expect(dev.locator("span")).not.toHaveText(first);
    const code = (await dev.locator("span").textContent())!.trim();
    // The sixth digit submits by itself: no button press. A refused code stays in the field, selected.
    let wrong = "000000";
    while (wrong === first || wrong === code) wrong = String(Number(wrong) + 1).padStart(6, "0");
    await page.getByLabel("Code").fill(wrong);
    await expect(page.getByRole("alert").filter({ hasText: /code isn.t right/i })).toBeVisible();
    await expect(page.getByLabel("Code")).toBeFocused();
    // A new code does not void the one sent before it (an email that arrives late still works): the first code signs in.
    // The same rule on the server and on the mock.
    expect(code).not.toBe(first);
    await page.getByLabel("Code").fill(first);
    await readyComposer(page);   // signed in: the new account's first-run welcome, then the chat
    await sleepInstance(page);
  });

  test("Google/Apple buttons follow /v1/config", async ({ page }) => {
    await page.goto("/signin");
    await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeEnabled();
    const cfg = await page.evaluate(async () => {
      const rt = await (await fetch("/config.json")).json();
      return (await (await fetch(`${rt.apiUrl}/v1/config`)).json()).features;
    });
    await expect(page.getByRole("button", { name: "Continue with Google" })).toHaveCount(cfg.google ? 1 : 0);
    await expect(page.getByRole("button", { name: "Continue with Apple" })).toHaveCount(cfg.apple ? 1 : 0);
  });

  // Since QA-007 a sleeping Vixi no longer takes the whole screen: the chat stays usable and one quiet row above the
  // composer says it is waking (packages/ui/src/components/app/wake-status.tsx). The app hears the sleep through the live
  // presence frame, wakes it at once (app-root's instance gate), and the row goes away once Vixi runs.
  test("asleep instance shows Waking Vixi… above a usable composer, then runs", async ({ appPage: page }, info) => {
    test.setTimeout(BOOT_TIMEOUT * 2);
    await expect(page.getByLabel("Message Vixi")).toBeVisible({ timeout: BOOT_TIMEOUT });
    const r = await sleepInstance(page);
    expect(r.status).toBe(200);
    if (new URL(page.url()).pathname !== "/app") await page.goto("/app"); // sleepInstance may have refreshed the token elsewhere
    const row = page.getByTestId("waking-inline");
    await expect(row).toBeVisible({ timeout: 30_000 });
    await expect(row).toContainText("Waking Vixi…");
    await expect(page.getByTestId("waking")).toHaveCount(0); // never the old full-screen gate
    await expect(page.getByLabel("Message Vixi")).toBeEditable();
    await shot(page, "W6.2", "waking", info);
    await expect(row).toHaveCount(0, { timeout: BOOT_TIMEOUT });
    await expect(page.getByLabel("Message Vixi")).toBeEditable();
  });
});
