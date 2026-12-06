// Payment approval with NO passkey yet, end to end on the LOCAL stack (scripts/dev, real control + edge + a real user instance
// driven by the scriptable mock model; payments are the fake processor): proposal card in the chat -> Approve -> "Set up a
// passkey" dialog -> the sign-in is older than 10 min, so the dialog confirms the person IN PLACE (account password, or a code
// "emailed" = the dev code control echoes) -> WebAuthn passkey creation (CDP virtual authenticator, user verification) ->
// the pending approval continues -> approval with the passkey (assertion) -> approved -> Vixi reports complete_payment.
// Also: a second approval with the passkey already there (no dialog), Decline, and Auto mode never auto-approving a payment.
// The person is never signed out and the URL and chat stay (docs/PAYMENTS.md "Passkey step-up").
//
//   DEV_SLOT=1 scripts/dev up --models mock
//   E2E_BASE_URL=http://s1.localhost:19000 E2E_DEV_SLOT=1 pnpm -C apps/website exec playwright test e2e/payments-passkey.spec.ts --project=desktop
//
// E2E_DEV_SLOT is the stack's slot: the spec ages the throwaway account's sign-in in that slot's Postgres (docker exec into
// vixi-dev-s<slot>-postgres-1) so the sign-in counts as older than RECENT_AUTH_MS, the way it is when the owner comes back
// after a while. Never runs against staging or production (needs E2E_DEV_SLOT and a local base URL). Screenshots go to
// E2E_SHOTS (default ~/dev/vixi-root/qa-archive/e2e-passkey).
import { evidenceDir } from "./evidence";
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Page, TestInfo } from "@playwright/test";
import { BOOT_TIMEOUT, LIVE, MOCK, apiAs, expect, signUp, sleepInstance, test } from "./fixtures";

const SLOT = process.env.E2E_DEV_SLOT;
const LOCAL = /^https?:\/\/([a-z0-9-]+\.)*localhost(:\d+)?$/.test(process.env.E2E_BASE_URL ?? "");
const SHOTS = process.env.E2E_SHOTS ?? evidenceDir("e2e-passkey", join(homedir(), "dev/vixi-root/qa-archive/e2e-passkey"));
const REPLY = 90_000;

async function snap(page: Page, name: string, info: TestInfo) {
  mkdirSync(SHOTS, { recursive: true });
  await expect(page.locator('[aria-live="polite"] > [role="status"]')).toHaveCount(0, { timeout: 8000 });
  await page.waitForTimeout(700); // dialogs fade and spring in: shoot the settled state
  await page.screenshot({ path: join(SHOTS, `${info.title.split(":")[0]}-${name}.png`) });
}

async function virtualAuthenticator(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
}

/** The account's sign-in is an hour old (the access token still works): what a person coming back later has. */
function ageSignIn(email: string) {
  const sql = `update devices set authenticated_at = now() - interval '1 hour' where user_id = (select id from users where email = '${email.replace(/'/g, "")}')`;
  const out = execFileSync("docker", ["--context", "orbstack", "exec", `vixi-dev-s${SLOT}-postgres-1`, "psql", "-U", "hermes", "-d", "hermes", "-tAc", sql], { encoding: "utf8" });
  expect(out).toMatch(/UPDATE [1-9]/);
  // ...and no in-place confirmation is on record for it either (control keeps those in Redis for 10 minutes).
  execFileSync("docker", ["--context", "orbstack", "exec", `vixi-dev-s${SLOT}-redis-1`, "sh", "-c",
    `redis-cli -a "$REDIS_PASSWORD" --no-auth-warning --scan --pattern '*reauth:recent:*' | xargs -r redis-cli -a "$REDIS_PASSWORD" --no-auth-warning del`], { encoding: "utf8" });
}

const PAY = (what: string, amount: string) =>
  `Buy ${what}. [[mock:tool request_payment ${JSON.stringify({
    merchant: "Test Coffee Co", merchant_domain: "coffee.example", purpose: `passkey e2e ${what}`, amount, currency: "CAD",
    items: [{ name: what, quantity: 1, unit_amount: amount }], merchant_account: "Test Coffee", saved_method: "Visa ••4242",
  })}]]`;
const COMPLETE = (id: string, amount: string, ref: string) =>
  `Order placed. [[mock:tool complete_payment ${JSON.stringify({ payment_id: id, amount, reference: ref })}]]`;

async function send(page: Page, text: string) {
  const box = page.getByLabel("Message Vixi");
  await box.fill(text);
  await box.press("Enter");
  await expect(box).toBeEmpty({ timeout: 30_000 });
}
const cardOf = (page: Page, n: number) => page.getByTestId("payment-card").nth(n);
const paymentId = async (card: ReturnType<typeof cardOf>) => (await card.getAttribute("data-payment-id"))!;

test.describe("payments: passkey set-up inside an approval (local stack)", () => {
  test.skip(!LIVE || MOCK || !SLOT || !LOCAL, "local stack only: E2E_BASE_URL=http://s1.localhost:19000 E2E_DEV_SLOT=1 (see the header)");
  test.describe.configure({ mode: "serial", timeout: 300_000 });
  // The local instance image can be older than this branch: /swarm/asks answers 503 there (nothing to do with payments).
  test.use({ allowConsole: [/status of 503|http 503 GET \S+\/swarm\/asks/] });

  /** The shared checks of "no passkey yet": the dialog, the in-place confirmation `how`, the passkey, and the approval that continues. */
  async function firstApproval(page: Page, info: TestInfo, how: "password" | "code", creds: { email: string; password: string }) {
    await send(page, PAY("a latte", "4.75"));
    const card = cardOf(page, 0);
    await expect(card).toHaveAttribute("data-status", "proposed", { timeout: REPLY });
    await expect(card.getByTestId("payment-total")).toContainText("4.75");
    await expect(card.getByTestId("route-merchant_account")).toBeVisible();
    await snap(page, "1-proposal-in-chat", info);
    ageSignIn(creds.email);
    const chatUrl = page.url();

    await card.getByTestId("payment-approve").click();
    const dialog = page.getByTestId("passkey-dialog");
    await expect(dialog).toBeVisible();
    await snap(page, "2-set-up-a-passkey-dialog", info);
    await page.getByTestId("passkey-create").click();
    // The sign-in is old: confirm in place, no sign-out.
    const stepUp = page.getByTestId("passkey-stepup");
    await expect(stepUp).toBeVisible();
    await expect(page.getByTestId("step-up-password")).toBeVisible();
    await snap(page, "3-confirm-its-you-in-place", info);
    // The owner's bug: "Sign in again" (a sign-out) as the way forward. Only the quiet "sign in again instead" link may exist.
    await expect(page.getByRole("button", { name: "Sign in again", exact: true })).toHaveCount(0);
    await expect(page.getByTestId("reauth")).toHaveText("Or sign in again instead");
    if (how === "password") {
      // A wrong password says so, in place: still signed in, same dialog.
      await page.getByTestId("step-up-password").fill("not-the-password-1");
      await page.getByTestId("step-up-confirm-password").click();
      await expect(page.getByTestId("passkey-stepup").getByRole("alert")).toBeVisible();
      await snap(page, "3a-wrong-password", info);
      expect(page.url()).toBe(chatUrl);
      await page.getByTestId("step-up-password").fill(creds.password);
      await page.getByTestId("step-up-confirm-password").click();
    } else {
      await page.getByTestId("step-up-send-code").click();
      const dev = page.getByTestId("dev-code");
      await expect(dev).toHaveText(/^\d{6}$/);
      await snap(page, "3b-emailed-code", info);
      await page.getByTestId("step-up-code").fill((await dev.textContent())!);
      await page.getByTestId("step-up-confirm-code").click();
    }
    await expect(page.getByRole("dialog").getByRole("heading", { name: "Passkey ready" })).toBeVisible({ timeout: 20_000 });
    await snap(page, "4-passkey-created", info);
    // Never signed out; the URL and the chat are where they were; the card still waits for the approval.
    expect(page.url()).toBe(chatUrl);
    expect((await apiAs(page, "GET", "/v1/me")).status).toBe(200);
    await expect(card).toHaveAttribute("data-status", "proposed");
    await page.getByTestId("passkey-continue").click();
    await expect(card).toHaveAttribute("data-status", /^(authorized|approved|processing|succeeded)$/, { timeout: REPLY });
    expect(page.url()).toBe(chatUrl);
    const pk = await apiAs<{ id: string }[]>(page, "GET", "/v1/passkeys");
    expect(pk.body).toHaveLength(1);
    return card;
  }

  test("A: password confirmation; approve; complete_payment; second approval with the passkey; decline", async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "desktop Chromium");
    await virtualAuthenticator(page);
    const creds = await signUp(page, info, "pk-pw");
    const card = await firstApproval(page, info, "password", creds);
    const id1 = await paymentId(card);
    const p1 = await apiAs<{ status: string; approvedVia: string | null }>(page, "GET", `/v1/payments/${id1}`);
    expect(p1.body.approvedVia).toBe("passkey");
    await snap(page, "5-approved", info);

    // Vixi reports the order: complete_payment recorded.
    await send(page, COMPLETE(id1, "4.75", "PK-E2E-1"));
    await expect(card).toHaveAttribute("data-status", "succeeded", { timeout: REPLY });
    await expect(card.getByTestId("payment-reference")).toContainText("PK-E2E-1");
    await snap(page, "6-complete-payment-recorded", info);

    // Second payment, the passkey exists: no set-up dialog, no confirmation (even with the sign-in old and nothing confirmed
    // in place); the passkey assertion approves it.
    ageSignIn(creds.email);
    await send(page, PAY("a muffin", "3.25"));
    const card2 = cardOf(page, 1);
    await expect(card2).toHaveAttribute("data-status", "proposed", { timeout: REPLY });
    await card2.getByTestId("payment-approve").click();
    await expect(page.getByTestId("passkey-dialog")).toHaveCount(0);
    await expect(card2).toHaveAttribute("data-status", /^(authorized|approved|processing|succeeded)$/, { timeout: REPLY });
    const p2 = await apiAs<{ approvedVia: string | null }>(page, "GET", `/v1/payments/${await paymentId(card2)}`);
    expect(p2.body.approvedVia).toBe("passkey");
    await snap(page, "7-second-approval-with-passkey", info);

    // Decline.
    await send(page, PAY("a scone", "2.50"));
    const card3 = cardOf(page, 2);
    await expect(card3).toHaveAttribute("data-status", "proposed", { timeout: REPLY });
    await card3.getByTestId("payment-decline").click();
    await expect(card3).toHaveAttribute("data-status", "declined", { timeout: REPLY });
    await snap(page, "8-declined", info);
    await sleepInstance(page);
  });

  test("B: emailed code confirmation; Auto mode never auto-approves a payment", async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "desktop Chromium");
    await virtualAuthenticator(page);
    const creds = await signUp(page, info, "pk-code");
    const card = await firstApproval(page, info, "code", creds);
    expect((await apiAs<{ approvedVia: string | null }>(page, "GET", `/v1/payments/${await paymentId(card)}`)).body.approvedVia).toBe("passkey");

    // Auto mode on this chat: a payment still waits for the person's device approval.
    await expect(page.getByLabel("Message Vixi")).toBeVisible({ timeout: BOOT_TIMEOUT });
    const sid = new URL(page.url()).pathname.split("/").filter(Boolean).pop()!;
    const mode = await page.evaluate(async ({ sid }) => {
      const rt = await (await fetch("/config.json")).json();
      const tokens: string | undefined = await new Promise((resolve) => {
        const req = indexedDB.open("hermes", 1);
        req.onsuccess = () => { const g = req.result.transaction("kv", "readonly").objectStore("kv").get("hermes.tokens"); g.onsuccess = () => resolve(g.result as string | undefined); };
      });
      const tok = (JSON.parse(tokens!) as { accessToken: string }).accessToken;
      const r = await fetch(`${rt.edgeUrl}/u/hermes-cloud/sessions/${encodeURIComponent(sid)}/approval-mode`, { method: "PUT", headers: { authorization: `Bearer ${tok}`, "content-type": "application/json" }, body: JSON.stringify({ mode: "auto" }) });
      return { status: r.status, body: await r.text() };
    }, { sid });
    expect(mode.status, mode.body).toBe(200);
    await send(page, PAY("a bagel", "3.00"));
    const auto = cardOf(page, 1);
    await expect(auto).toHaveAttribute("data-status", "proposed", { timeout: REPLY });
    await page.waitForTimeout(8000);
    await expect(auto).toHaveAttribute("data-status", "proposed");
    const pa = await apiAs<{ status: string; approvedVia: string | null }>(page, "GET", `/v1/payments/${await paymentId(auto)}`);
    expect(pa.body).toMatchObject({ status: "proposed", approvedVia: null });
    await snap(page, "9-auto-mode-stays-proposed", info);
    await sleepInstance(page);
  });

  test("C: Payments page: add a passkey with the emailed code, remove it with the password; never signed out", async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "desktop Chromium");
    await virtualAuthenticator(page);
    const creds = await signUp(page, info, "pk-page");
    await page.goto("/app/payments");
    await expect(page.getByRole("heading", { name: "Payments", level: 1 })).toBeVisible({ timeout: BOOT_TIMEOUT });
    ageSignIn(creds.email);
    const pageUrl = page.url();
    await page.getByTestId("add-passkey").click();
    await expect(page.getByTestId("step-up")).toBeVisible();
    await page.getByTestId("step-up-send-code").click();
    const dev = page.getByTestId("dev-code");
    await expect(dev).toHaveText(/^\d{6}$/);
    await snap(page, "1-add-confirm-in-place", info);
    await page.getByTestId("step-up-code").fill((await dev.textContent())!);
    await page.getByTestId("step-up-confirm-code").click();
    await expect(page.getByTestId("passkey-row")).toHaveCount(1, { timeout: 20_000 });
    await snap(page, "2-passkey-added", info);
    expect(page.url()).toBe(pageUrl);

    // Remove it: the sign-in is old again, so control asks to confirm in place (a modal, one only), then removes.
    ageSignIn(creds.email);
    await page.getByTestId("passkey-row").getByRole("button", { name: /Remove/ }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Remove" }).click();
    const modal = page.getByTestId("passkey-remove-stepup");
    await expect(modal).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(1);
    await snap(page, "3-remove-confirm-in-place", info);
    await modal.getByTestId("step-up-password").fill(creds.password);
    await modal.getByTestId("step-up-confirm-password").click();
    await expect(page.getByTestId("passkey-row")).toHaveCount(0, { timeout: 20_000 });
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(page.url()).toBe(pageUrl);
    expect((await apiAs(page, "GET", "/v1/me")).status).toBe(200);
    await snap(page, "4-passkey-removed", info);
    await sleepInstance(page);
  });
});
