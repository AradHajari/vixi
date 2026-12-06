// W6.3: web app — chat streaming, stop, sessions, connections hub, credential modal, devices, settings (payments: payments.spec.ts).
// Mock/live agnostic: every test creates its own data on the worker's shared account and asserts behaviour,
// not canned text. Mock-only: the B9 engine choice (needs Codex connected).
import type { Locator, Page, TestInfo } from "@playwright/test";
import { BOOT_TIMEOUT, LIVE, MOCK, REPLY_TIMEOUT, apiAs, expect, gotoTab, isMobile, mockPost, newContext, openSidebar, settingsSection, shot, test } from "./fixtures";

const assistant = (page: Page) => page.locator('li[data-role="assistant"]');
const TOOL_PROMPT = "Use your terminal tool to run `echo hermes-e2e` and tell me the output.";
const LONG_PROMPT = "Write a 1500-word story about a lighthouse keeper, in many short paragraphs.";
// Syntactically valid `claude setup-token` shape (the control API validates the format); not a real token.
const FAKE_CLAUDE_TOKEN = "sk-ant-oat01-e2eFAKEtokenNOTreal0123456789abcdefABCDEF";

async function newChat(page: Page) {
  await page.goto("/app");
  await expect(page.getByLabel("Message Vixi")).toBeVisible({ timeout: BOOT_TIMEOUT });
}

async function send(page: Page, text: string) {
  await page.getByLabel("Message Vixi").fill(text);
  await page.keyboard.press("Enter");
}

async function sessionsList(page: Page, info: TestInfo) {
  if (isMobile(info)) await openSidebar(page);
  return page.getByTestId("sessions").filter({ visible: true });
}

async function textLength(l: Locator) {
  return ((await l.textContent()) ?? "").length;
}

test.describe("web app", () => {
  test.describe.configure({ timeout: REPLY_TIMEOUT * 2 + BOOT_TIMEOUT });

  test("chat streams a real reply with tool steps", async ({ freshPage: page }, info) => {
    await newChat(page);
    await shot(page, "W6.3", "chat-empty", info);
    await send(page, TOOL_PROMPT);
    await expect(page.locator('li[data-role="user"]').last()).toHaveText(TOOL_PROMPT);
    const reply = assistant(page).last();
    // The mock can finish within a frame under load; live replies are always seen streaming.
    await expect(reply).toHaveAttribute("data-status", MOCK ? /streaming|done/ : "streaming");
    // Tool calls fold into one summary row per group; its rows (tool-pill) show when the group is opened.
    await expect(reply.getByTestId("tool-group").first()).toBeVisible({ timeout: REPLY_TIMEOUT });
    await expect(reply.getByTestId("assistant-text")).toContainText("hermes-e2e", { timeout: REPLY_TIMEOUT });
    await expect(reply).toHaveAttribute("data-status", "done", { timeout: REPLY_TIMEOUT });
    await expect(reply.locator('[data-testid="tool-pill"][data-status="running"]')).toHaveCount(0);
    // A finished command is one line ("Ran a command"); the terminal block opens from it.
    const ran = reply.getByTestId("command-line").first();
    await expect(ran).toHaveAttribute("data-outcome", "done");
    await expect(ran).toContainText("Ran a command");
    await expect(reply.getByTestId("terminal-card")).toBeHidden();
    await ran.getByRole("button", { expanded: false }).first().click();
    await expect(reply.getByTestId("terminal-card").first()).toBeVisible();
    await shot(page, "W6.3", "chat", info);

    // Markdown + code highlighting from a real answer
    await send(page, "Reply with only a fenced ```python code block that defines a function greet(name) returning a greeting. No prose.");
    const code = assistant(page).last();
    await expect(code).toHaveAttribute("data-status", "done", { timeout: REPLY_TIMEOUT });
    await expect(code.locator("pre code")).toContainText("def greet");
    await expect(code.locator(".hljs-keyword").first()).toBeVisible();
    await shot(page, "W6.3", "chat-code", info);

    // The session shows in the list and reloads from history
    const list = await sessionsList(page, info);
    await expect(list.locator('button[aria-current="true"]')).toBeVisible();
    await shot(page, "W6.3", "sessions", info);
    await page.reload();
    await expect(page.locator('li[data-role="user"]').first()).toHaveText(TOOL_PROMPT, { timeout: 30_000 });
    await expect(assistant(page).first()).toContainText("hermes-e2e");
    await expect(assistant(page).first().getByTestId("tool-group").first()).toBeVisible();
  });

  test("stop ends a streaming reply", async ({ freshPage: page }, info) => {
    await newChat(page);
    await send(page, LONG_PROMPT);
    const reply = assistant(page).last();
    const text = reply.getByTestId("assistant-text");
    await expect.poll(() => textLength(text), { timeout: REPLY_TIMEOUT }).toBeGreaterThan(60);
    await shot(page, "W6.3", "chat-streaming", info);
    await page.getByRole("button", { name: "Stop" }).click();
    await expect(reply).toHaveAttribute("data-status", "stopped");
    await expect(reply.getByTestId("stopped")).toBeVisible();
    const len = await textLength(text);
    await page.waitForTimeout(2500);
    expect(await textLength(text)).toBe(len);
    // The round send/stop button is back to its idle face (the Stop face is hidden from the accessibility tree).
    await expect(page.getByRole("button", { name: "Stop" })).toHaveCount(0);
  });

  test("new chat while a reply streams: the old run stops and the new chat can send right away", async ({ freshPage: page }) => {
    await newChat(page);
    await send(page, LONG_PROMPT);
    await expect.poll(() => textLength(assistant(page).last().getByTestId("assistant-text")), { timeout: REPLY_TIMEOUT }).toBeGreaterThan(60);
    await ((page.viewportSize()?.width ?? 1360) < 1024 ? page.getByLabel("New chat", { exact: true }) : page.getByRole("button", { name: /^New chat/ })).filter({ visible: true }).first().click();
    // The chat is left at once (the URL drops ?s=, the composer is freed); the Stop face is hidden from the a11y tree, so check the route.
    await expect(page).not.toHaveURL(/[?&]s=/, { timeout: 2000 });
    await expect(page.getByRole("heading", { name: "What should Vixi do?" })).toBeVisible({ timeout: 2000 });
    await send(page, "Say hello in three words.");
    await expect(page.getByLabel("Message Vixi")).toBeEmpty();
    await expect(page.locator('li[data-role="user"]')).toHaveCount(1);
    await expect(assistant(page).last()).toHaveAttribute("data-status", "done", { timeout: REPLY_TIMEOUT });
  });

  /** Rename/Delete on a chat row: hover icons on a mouse, the 44px More menu on touch. */
  async function rowAction(row: import("@playwright/test").Locator, action: "Rename" | "Delete") {
    // Phones: selecting/deleting a chat closes the drawer; reopen it.
    await openSidebar(row.page());
    const more = row.getByRole("button", { name: /^More(: |$)/ }); // "More: <chat title>" since the sidebar rows carry the title
    if (await more.isVisible()) {
      await more.click();
      await row.page().getByRole("menuitem", { name: action, exact: true }).click();
    } else {
      await row.getByRole("button", { name: new RegExp(`^${action} `) }).click();
    }
  }

  test("rename and delete a session", async ({ freshPage: page }, info) => {
    await newChat(page);
    await send(page, "Say hello in three words.");
    await expect(assistant(page).last()).toHaveAttribute("data-status", "done", { timeout: REPLY_TIMEOUT });
    const title = `Trip ${Date.now().toString(36)}`;
    let list = await sessionsList(page, info);
    const current = list.locator("li").filter({ has: page.locator('button[aria-current="true"]') });
    await rowAction(current, "Rename");
    await list.getByLabel("Chat title").fill(title);
    const patched = page.waitForResponse((r) => r.request().method() === "PATCH" && r.url().includes("/api/sessions/"));
    await list.getByLabel("Chat title").press("Enter");
    expect((await patched).ok()).toBe(true);
    await expect(list.getByRole("button", { name: new RegExp(`^${title}`) })).toBeVisible();
    await page.reload();
    await expect(page.getByLabel("Message Vixi")).toBeVisible({ timeout: BOOT_TIMEOUT });
    list = await sessionsList(page, info);
    await expect(list.getByRole("button", { name: new RegExp(`^${title}`) })).toBeVisible({ timeout: 30_000 });
    // Delete has no confirm dialog: the row goes, "Chat deleted · Undo" shows, and the DELETE only goes out after 5 s.
    const deletes: string[] = [];
    page.on("request", (r) => { if (r.method() === "DELETE" && r.url().includes("/api/sessions/")) deletes.push(r.url()); });
    await rowAction(list.locator("li").filter({ hasText: title }), "Delete");
    await expect(list.getByRole("button", { name: new RegExp(`^${title}`) })).toHaveCount(0);
    await shot(page, "W6.3", "delete-session", info);
    await page.locator(".app-toast").getByRole("button", { name: "Undo", exact: true }).click();
    await expect(list.getByRole("button", { name: new RegExp(`^${title}`) })).toBeVisible();
    await page.waitForTimeout(6_000);
    expect(deletes).toHaveLength(0);
    // Delete again and let the Undo window run out.
    const deleted = page.waitForResponse((r) => r.request().method() === "DELETE" && r.url().includes("/api/sessions/"), { timeout: 20_000 });
    await rowAction(list.locator("li").filter({ hasText: title }), "Delete");
    expect((await deleted).ok()).toBe(true);
    expect(deletes).toHaveLength(1);
    await expect(list.getByRole("button", { name: new RegExp(`^${title}`) })).toHaveCount(0);
    await expect(page).toHaveURL(/\/app$/);
    await page.reload();
    await expect(page.getByLabel("Message Vixi")).toBeVisible({ timeout: BOOT_TIMEOUT });
    list = await sessionsList(page, info);
    await expect(list.getByRole("button", { name: new RegExp(`^${title}`) })).toHaveCount(0);
  });

  test("connections hub: not configured, device code, paste token, secret, disconnect", async ({ appPage: page, context }, info) => {
    await gotoTab(page, "Connections");
    const card = (id: string) => page.getByTestId(`conn-${id}`);
    // Microsoft has no OAuth app on any environment yet (G-9); Google/Slack/Spotify/GitHub do.
    // An app without one is "Coming soon": no Connect button, only "Request it".
    await expect(card("microsoft").getByTestId("conn-coming-soon")).toHaveText("Coming soon");
    await expect(card("microsoft").getByRole("button")).toHaveText("Request it");
    // Start clean (the account is shared across this worker's tests).
    for (const id of ["telegram", "claude_code", "codex"]) {
      const b = card(id).getByRole("button", { name: "Disconnect" });
      if (await b.isVisible()) { await b.click(); await page.getByRole("dialog").getByRole("button", { name: "Disconnect" }).click(); await expect(card(id)).not.toHaveAttribute("data-state", "connected"); }
    }
    await shot(page, "W6.3", "connections", info, { fullPage: true });

    // Device code (Codex): code card + Copy & Open + polling. Live codes come from OpenAI (e.g. ZCWI-LRGIU).
    await card("codex").getByRole("button", { name: /Connect|Continue/ }).click();
    const dc = page.getByTestId("device-code");
    await expect(dc).toBeVisible();
    await expect(dc.locator("p.cn-code")).toHaveText(/^[A-Z0-9]{4,}-[A-Z0-9]{4,}$/);
    await expect(dc.getByText("Waiting for you to approve")).toBeVisible();
    await shot(page, "W6.3", "device-code", info);
    const popup = page.context().waitForEvent("page");
    await dc.getByRole("button", { name: /Copy & Open/ }).click();
    const verify = await popup;
    if (!isMobile(info)) expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/^[A-Z0-9]{4,}-[A-Z0-9]{4,}$/);
    await verify.close();
    if (MOCK) {
      await expect(dc.getByText("Connected")).toBeVisible({ timeout: 15_000 });
      await expect(card("codex")).toHaveAttribute("data-state", "connected");
    } else {
      // Can't approve a real OpenAI login in CI: the card keeps polling until closed.
      await page.getByRole("dialog").getByRole("button", { name: "Close" }).click();
      await expect(card("codex")).toHaveAttribute("data-state", /connecting|not_connected/);
    }
    void context;

    // Paste token (Claude Code)
    await card("claude_code").getByRole("button", { name: "Connect" }).click();
    const pt = page.getByTestId("paste-token");
    await expect(pt).toBeVisible();
    await pt.getByLabel(/Token from/).fill("not-a-token");
    await page.getByRole("dialog").getByRole("button", { name: "Connect", exact: true }).click();
    await expect(pt.getByRole("alert")).toContainText(/doesn.t look like/);
    await pt.getByLabel(/Token from/).fill(FAKE_CLAUDE_TOKEN);
    await shot(page, "W6.3", "paste-token", info);
    await page.getByRole("dialog").getByRole("button", { name: "Connect", exact: true }).click();
    await expect(card("claude_code")).toHaveAttribute("data-state", "connected");
    await expect(card("claude_code")).toContainText("Claude subscription");

    if (MOCK) {
      // B9: both connected → ask once (Codex can only be connected for real by approving the device login)
      const choice = page.getByTestId("engine-choice");
      await expect(choice).toBeVisible();
      await shot(page, "W6.3", "engine-choice", info);
      await choice.getByRole("button", { name: /Codex/ }).click();
      await expect(choice).toHaveCount(0);
      await expect(page.getByText("Codex is now your default for coding")).toBeVisible();
    }

    // Telegram: a guided dialog, not a token sheet. With the manager bot Telegram creates the bot (no token); without it the
    // dialog walks through @BotFather (own bot). Only the mock can finish it (a real Telegram account is needed).
    await card("telegram").getByRole("button", { name: "Connect" }).click();
    const tg = page.getByTestId("telegram-managed").or(page.getByTestId("telegram-own"));
    await expect(tg).toBeVisible();
    await expect(page.getByTestId("credential-form")).toHaveCount(0);
    await shot(page, "W6.3", "telegram-dialog", info);
    if (MOCK) {
      await expect(page.getByTestId("telegram-managed")).toBeVisible(); // the mock has a manager bot: nothing to paste
      await expect(page.getByTestId("telegram-connected")).toBeVisible({ timeout: 15_000 });
      await expect(page.getByTestId("telegram-open-chat")).toBeVisible();
      await page.getByRole("dialog").getByRole("button", { name: "Done" }).click();
      await expect(card("telegram")).toHaveAttribute("data-state", "connected");
    } else {
      await page.getByRole("dialog").getByRole("button", { name: /cancel|close/i }).first().click();
    }

    // OAuth: GitHub completes via popup when configured; otherwise it shows "Needs setup by admin".
    if (await card("github").getByRole("button", { name: "Connect" }).isVisible()) {
      const gh = page.context().waitForEvent("page");
      await card("github").getByRole("button", { name: "Connect" }).click();
      const ghPage = await gh;
      if (LIVE && !MOCK) {
        // A real provider app: the popup must reach GitHub's authorize page with our callback; a fresh test
        // browser can't sign in to GitHub, so stop there.
        await ghPage.waitForURL(/github\.com\/(login|login\/oauth\/authorize)/, { timeout: 15_000 });
        expect(decodeURIComponent(decodeURIComponent(ghPage.url()))).toContain("/v1/oauth/callback/github");
        await ghPage.close();
        // Closing the provider window without finishing is noticed; Cancel dismisses the dialog.
        await expect(page.getByTestId("oauth-abandoned")).toBeVisible({ timeout: 10_000 });
        await page.getByTestId("oauth-wait").getByRole("button", { name: "Cancel" }).click();
        await expect(page.getByTestId("oauth-wait")).toHaveCount(0);
      } else {
        await ghPage.waitForEvent("close", { timeout: 10_000 }).catch(() => ghPage.close());
        await expect(card("github")).toHaveAttribute("data-state", "connected", { timeout: 10_000 });
      }
    } else {
      await expect(card("github").getByTestId("conn-coming-soon")).toHaveText("Coming soon");
    }
    await shot(page, "W6.3", "connections-connected", info, { fullPage: true });

    // Settings: engine follows connections; saved credentials listed without values
    await gotoTab(page, "Settings");
    await settingsSection(page, "connections");
    await page.getByRole("radiogroup", { name: "Default coding engine" }).getByRole("radio", { name: "Claude Code" }).click();
    await expect(page.getByTestId("engine-current")).toContainText("Using Claude Code");
    await expect(page.getByTestId("vault")).toContainText("Claude Code");

    // Disconnect (cleanup for the shared account)
    await gotoTab(page, "Connections");
    for (const id of ["telegram", "claude_code", "github", "codex"]) {
      const b = card(id).getByRole("button", { name: "Disconnect" });
      if (await b.isVisible()) {
        await b.click();
        await page.getByRole("dialog").getByRole("button", { name: "Disconnect" }).click();
        await expect(card(id)).not.toHaveAttribute("data-state", "connected");
      }
    }
  });

  test("whatsapp: QR from the instance, scan → connected as +number, disconnect", async ({ appPage: page }, info) => {
    test.skip(!MOCK, "needs a phone to scan the QR; covered against the mock (scan after a few polls)");
    await gotoTab(page, "Connections");
    const card = page.getByTestId("conn-whatsapp");
    await expect(card.getByTestId("conn-coming-soon")).toHaveCount(0);
    await card.getByRole("button", { name: "Connect" }).click();
    const link = page.getByTestId("whatsapp-link");
    await expect(page.getByTestId("whatsapp-qr")).toBeVisible();
    await expect(page.getByTestId("whatsapp-qr")).toHaveAttribute("data-qr", /^2@mock-whatsapp-qr-/);
    await expect(link).toContainText("Linked devices");
    await shot(page, "whatsapp", "qr", info);
    await expect(page.getByTestId("whatsapp-connected")).toContainText("Connected as +15550100", { timeout: 15_000 });
    await expect(link).toContainText("Message yourself");
    await shot(page, "whatsapp", "connected", info);
    await page.getByRole("dialog").getByRole("button", { name: "Done" }).click();
    await expect(card).toHaveAttribute("data-state", "connected");
    await expect(card).toContainText("+15550100"); // the row shows a "Connected" badge and the number
    await card.getByRole("button", { name: "Disconnect" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Disconnect" }).click();
    await expect(card).toHaveAttribute("data-state", "not_connected");
  });

  test("credential request from another device arrives live and is fulfilled", async ({ appPage: page }, info) => {
    // Any request created for this user (here: started via the API, as another device would) is pushed over
    // the edge `events` channel; the modal must appear without a reload.
    const r = await apiAs<{ kind: string; requestId: string }>(page, "POST", "/v1/connections/duffel/start", {});
    expect(r.status).toBe(200);
    expect(r.body.kind).toBe("secret");
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("Duffel needs your details", { timeout: 20_000 });
    await shot(page, "W6.3", "credential-request", info);
    await dialog.getByLabel(/Duffel access token/).fill("duffel_test_e2eFAKE");
    await dialog.getByRole("button", { name: "Show value" }).click();
    await expect(dialog.getByLabel(/Duffel access token/)).toHaveAttribute("type", "text");
    await dialog.getByRole("button", { name: "Save securely" }).click();
    await expect(page.getByText("Saved to your vault for Duffel")).toBeVisible();
    const pending = await apiAs<Array<{ id: string }>>(page, "GET", "/v1/credential-requests?status=pending");
    expect(pending.body.find((x) => x.id === r.body.requestId)).toBeUndefined();
    await gotoTab(page, "Settings");
    await settingsSection(page, "connections");
    await expect(page.getByTestId("vault")).toContainText("Duffel");
    await expect(page.getByTestId("vault")).not.toContainText("duffel_test_e2eFAKE");
    await apiAs(page, "DELETE", "/v1/connections/duffel");
  });

  test("CONN-CANCEL: closing the credential sheet declines the request on the server", async ({ appPage: page }) => {
    const r = await apiAs<{ requestId: string }>(page, "POST", "/v1/connections/duffel/start", {});
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("Duffel needs your details", { timeout: 20_000 });
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect.poll(async () => (await apiAs<Array<{ id: string }>>(page, "GET", "/v1/credential-requests?status=pending")).body.some((x) => x.id === r.body.requestId)).toBe(false);
    const declined = await apiAs<Array<{ id: string }>>(page, "GET", "/v1/credential-requests?status=declined");
    expect(declined.body.some((x) => x.id === r.body.requestId)).toBe(true);
    await page.reload();
    await expect(page.getByLabel("Message Vixi")).toBeVisible({ timeout: BOOT_TIMEOUT });
    await expect(page.getByRole("dialog")).toBeHidden();
  });

  test("devices: list, this device, revoke another", async ({ appPage: page, account, browser }, info) => {
    const other = await newContext(browser, info.project.use as Parameters<typeof newContext>[1]);
    const p2 = await other.newPage(); // not console-watched: a revoked device logs expected 401s / socket drops
    await p2.goto("/signin");
    await p2.getByLabel("Email").fill(account.email);
    await p2.getByLabel("Password").fill(account.password);
    await p2.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(p2.getByLabel("Message Vixi")).toBeVisible({ timeout: BOOT_TIMEOUT });
    const p2Id = (await apiAs<Array<{ id: string; current?: boolean }>>(p2, "GET", "/v1/devices")).body.find((d) => d.current)!.id;

    await gotoTab(page, "Devices");
    const rows = page.getByTestId("device-row");
    await expect(rows.first()).toContainText("This device");
    const target = page.locator(`[data-device-id="${p2Id}"]`);
    await expect(target).toBeVisible();
    await expect(target).not.toContainText("This device");
    await shot(page, "W6.3", "devices", info);
    await target.getByRole("button", { name: "Revoke" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Revoke" }).click();
    await expect(target).toHaveCount(0);

    // The revoked tab may already be navigating to /signin; a reload racing that is aborted, which is fine.
    await p2.reload().catch(() => undefined);
    await expect(p2).toHaveURL(/\/signin/, { timeout: 20_000 });
    await other.close();
  });

  test("settings: approval mode, keep awake, spending limits, theme; persisted", async ({ appPage: page }, info) => {
    await gotoTab(page, "Settings");
    await settingsSection(page, "approvals");
    const review = page.getByRole("radiogroup", { name: "Approval mode" });
    const awake = page.getByRole("radiogroup", { name: "Keep awake" });
    await review.getByTestId("review-smart").click();
    await expect(review.getByTestId("review-smart")).toHaveAttribute("aria-checked", "true");
    await expect(page.getByTestId("approval-floors")).toContainText("Operating the Vixi AI app itself");
    await settingsSection(page, "account");
    // Keep awake and best-of-two are Pro features: Free shows the upgrade prompt (mock: then grant Pro to test them).
    if ((await page.getByTestId("settings-plan").textContent())?.includes("Free")) {
      await expect(page.getByTestId("upgrade-keepAwake")).toContainText("Pro");
      await expect(awake.getByRole("radio", { name: "1 hour" })).toBeDisabled();
      test.skip(!MOCK, "live: plan features need a paid plan");
      const me = await apiAs<{ user: { email: string } }>(page, "GET", "/v1/me");
      await mockPost("/__mock/billing/complimentary", { email: me.body.user.email, on: true });
      await page.reload();
      await expect(page.getByTestId("settings-plan")).toContainText("Pro", { timeout: BOOT_TIMEOUT });
    }
    await awake.getByRole("radio", { name: "1 hour" }).click();
    await expect(page.getByText(/Pinned awake until/)).toBeVisible();
    const per = String(200 + Math.floor(Math.random() * 50));
    await settingsSection(page, "spending");
    await page.getByLabel("Per purchase").fill(per);
    await page.getByLabel("Per month").fill("1000");
    await page.getByLabel("Currency").selectOption("USD");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText("Spending limits saved")).toBeVisible();
    await settingsSection(page, "connections");
    const best = page.getByRole("switch", { name: "Best of two" });
    const bestBefore = await best.getAttribute("aria-checked");
    await best.click();
    await expect(best).not.toHaveAttribute("aria-checked", bestBefore!);
    await shot(page, "W6.3", "settings", info, { fullPage: true });

    await page.reload();
    await settingsSection(page, "approvals");
    await expect(review.getByTestId("review-smart")).toHaveAttribute("aria-checked", "true", { timeout: BOOT_TIMEOUT });
    await settingsSection(page, "spending");
    await expect(page.getByText(new RegExp(`\\$${per}\\.00 per purchase`))).toBeVisible();
    await settingsSection(page, "account");
    await expect(awake.getByRole("radio", { name: "1 hour" })).toHaveAttribute("aria-checked", "true");
    await settingsSection(page, "connections");
    await expect(best).not.toHaveAttribute("aria-checked", bestBefore!);

    await settingsSection(page, "spending");
    await page.getByLabel("Per purchase").fill("2000");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("alert").filter({ hasText: /monthly limit/ })).toContainText("can’t be above the monthly limit");

    await settingsSection(page, "appearance");
    await page.getByRole("radiogroup", { name: "Theme" }).getByRole("radio", { name: "Light" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await gotoTab(page, "Chat");
    await shot(page, "W6.3", "chat-light", info);

    // Restore defaults for the shared account.
    await gotoTab(page, "Settings");
    await settingsSection(page, "approvals");
    await review.getByTestId("review-manual").click();
    await expect(review.getByTestId("review-manual")).toHaveAttribute("aria-checked", "true");
    await settingsSection(page, "account");
    await awake.getByRole("radio", { name: "Off" }).click();
    await settingsSection(page, "connections");
    await best.click();
    await expect(best).toHaveAttribute("aria-checked", bestBefore!);
    await settingsSection(page, "appearance");
    await page.getByRole("radiogroup", { name: "Theme" }).getByRole("radio", { name: "Dark" }).click();
    await settingsSection(page, "account");
    await expect(page.getByText("Vixi may sleep when idle")).toBeVisible();
  });

  test("chat approvals: approve and deny round-trip, per-chat mode override", async ({ freshPage: page }, info) => {
    test.skip(!MOCK, "needs a deterministic flagged command; the mock asks for approval on 'dangerous' messages");
    await newChat(page);
    const badge = page.getByTestId("approval-mode");
    // New accounts start in Auto (owner policy 2026-11-09); this chat is switched to Ask first.
    await expect(badge).toHaveAttribute("data-mode", "auto");
    await badge.click();
    await page.getByTestId("mode-manual").click();
    await expect(badge).toHaveAttribute("data-mode", "manual");
    await page.keyboard.press("Escape");
    await send(page, "Please do something dangerous: clean the build folder");
    const reply = assistant(page).last();
    const card = reply.getByTestId("approval-card");
    await expect(card).toHaveAttribute("data-state", "pending", { timeout: REPLY_TIMEOUT });
    await expect(card.getByTestId("approval-command")).toHaveText("rm -rf ./build");
    await shot(page, "W6.3", "chat-approval", info);
    await card.getByRole("button", { name: "Allow once" }).click();
    // An answered ask folds away: the card leaves and the command it was about stays as one line that says it ran.
    await expect(card).toHaveCount(0);
    await expect(reply).toHaveAttribute("data-status", "done", { timeout: REPLY_TIMEOUT });
    await expect(reply.getByTestId("command-line").first()).toHaveAttribute("data-outcome", "done");
    await expect(reply.getByTestId("assistant-text")).toContainText("deleted");

    await send(page, "Again, something dangerous please");
    const second = assistant(page).last();
    const card2 = second.getByTestId("approval-card");
    await expect(card2).toHaveAttribute("data-state", "pending", { timeout: REPLY_TIMEOUT });
    await card2.getByRole("button", { name: "Deny" }).click();
    // Denied folds away too; the line left behind says the command was not run.
    await expect(card2).toHaveCount(0);
    await expect(second.getByTestId("command-line").first()).toHaveAttribute("data-outcome", "denied", { timeout: REPLY_TIMEOUT });
    await expect(second.getByTestId("assistant-text")).toContainText("did not", { timeout: REPLY_TIMEOUT });
    await expect(second).toHaveAttribute("data-status", "done", { timeout: REPLY_TIMEOUT });

    // Auto: no card; back to Ask afterwards.
    await badge.click();
    await page.getByTestId("mode-auto").click(); // one segmented control: Ask · Smart · Auto, for this chat only
    await expect(badge).toHaveAttribute("data-mode", "auto");
    await send(page, "One more dangerous cleanup");
    const third = assistant(page).last();
    await expect(third).toHaveAttribute("data-status", "done", { timeout: REPLY_TIMEOUT });
    await expect(third.getByTestId("approval-card")).toHaveCount(0);
    await page.reload();
    await expect(page.getByTestId("approval-mode")).toHaveAttribute("data-mode", "auto", { timeout: BOOT_TIMEOUT });
    await page.getByTestId("approval-mode").click();
    await page.getByTestId("mode-manual").click();
    await expect(page.getByTestId("approval-mode")).toHaveAttribute("data-mode", "manual");
  });
});

test.describe("web app (hardware keyboard)", () => {
  test.describe.configure({ timeout: REPLY_TIMEOUT * 2 + BOOT_TIMEOUT });
  // Evaluated before fixtures, so the skipped mobile run never signs up an account.
  test.skip(({ isMobile }) => !!isMobile, "hardware keyboard tests run on desktop");

  test("keyboard: Shift+Enter newline, Enter sends, Esc stops", async ({ freshPage: page }) => {
      await newChat(page);
      await page.getByLabel("Message Vixi").focus();
      await page.keyboard.type("Write a 1500-word story about a lighthouse keeper,");
      await page.keyboard.press("Shift+Enter");
      await page.keyboard.type("in many short paragraphs.");
      await page.keyboard.press("Enter");
      await expect(page.locator('li[data-role="user"]').last()).toHaveText("Write a 1500-word story about a lighthouse keeper,\nin many short paragraphs.");
      const reply = assistant(page).last();
      await expect.poll(() => textLength(reply.getByTestId("assistant-text")), { timeout: REPLY_TIMEOUT }).toBeGreaterThan(30);
      await page.keyboard.press("Escape");
      await expect(reply).toHaveAttribute("data-status", "stopped");
    });
});
