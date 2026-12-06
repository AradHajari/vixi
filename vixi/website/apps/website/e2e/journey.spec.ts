// Vixi AI for Work end to end (mock API): the public site → sign-up with the work intent → company onboarding →
// Work home, plus the other ways into the product: a plan picked on /pricing, an existing user with an org, an invite
// link for a brand-new person, and "Sign in with SSO". Evidence: evidence/ENT-E2E/<step>-<project>.png.
import type { Page, TestInfo } from "@playwright/test";
import { API, MOCK, apiAs, expect, isMobile, mockPost, newContext, readyComposer, shot as rawShot, test, uniqueEmail } from "./fixtures";

const TASK = "ENT-E2E";
const PASSWORD = "correct-horse-42";

async function shot(page: Page, name: string, info: TestInfo, fullPage = false) {
  await expect(page.locator('[aria-live="polite"] > [role="status"]')).toHaveCount(0, { timeout: 8000 });
  await page.waitForTimeout(300);
  await rawShot(page, TASK, name, info, { fullPage });
}

/** Fills the sign-up form the CTA opened and submits it. */
async function signUpHere(page: Page, info: TestInfo, tag: string, name = "Robin Ortega") {
  const email = uniqueEmail(tag, info);
  await page.getByLabel("Name").fill(name);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create my Vixi" }).click();
  return email;
}

/** Wizard steps 1–4 with the least input: name, no domain, no apps, no kits. */
async function quickWizard(page: Page, company: string) {
  await expect(page.getByTestId("onboarding-step-1")).toBeVisible({ timeout: 30_000 });
  await page.getByLabel("Company name").fill(company);
  await page.getByLabel("Work email domain").fill("");
  await page.getByRole("button", { name: "Create team" }).click();
  await expect(page.getByTestId("onboarding-step-2")).toBeVisible();
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByTestId("onboarding-step-3")).toBeVisible();
  await page.getByRole("button", { name: "Skip for now" }).click();
  await expect(page.getByTestId("onboarding-step-4")).toBeVisible();
  await page.getByRole("button", { name: "Skip", exact: true }).click();
  await expect(page.getByTestId("onboarding-step-5")).toBeVisible();
}

test.describe("Vixi AI for Work journey", () => {
  test.skip(!MOCK, "the journey runs against the mock API");
  test.describe.configure({ timeout: 150_000 });
  // Invites over the seat limit answer 402 upgrade_required on purpose (then the seat picker shows).
  test.use({ allowConsole: [/status of 402/] });

  test("landing /enterprise → pilot CTA → sign up → onboarding wizard → Work home", async ({ page }, info) => {
    await page.goto("/enterprise");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await shot(page, "1-teams", info);
    await page.getByRole("link", { name: "Start a pilot" }).first().click();

    await expect(page).toHaveURL(/\/signup\?plan=work$/);
    await expect(page.getByTestId("work-intent")).toHaveText(/Vixi AI for Work · Team plan/i);
    await expect(page.getByRole("heading", { level: 1, name: "Create your account" })).toBeVisible();
    await expect(page.getByTestId("signup-plan-free")).toHaveCount(0); // personal plans aren't offered here
    await shot(page, "2-signup", info);
    await signUpHere(page, info, "journey");

    // Straight into the wizard, without waiting for the personal Vixi to finish starting.
    await expect(page).toHaveURL(/\/app\/work\/onboarding\?plan=team&interval=month$/, { timeout: 30_000 });
    await expect(page.getByTestId("onboarding-plan")).toContainText("Team plan · step 1 of 5");
    await shot(page, "3-onboarding-company", info);
    await page.getByLabel("Company name").fill("Globex Robotics");
    await page.getByLabel("Work email domain").fill("globex.example");
    await page.getByRole("button", { name: "Create team" }).click();

    await expect(page.getByTestId("onboarding-step-2")).toBeVisible();
    await expect(page.getByTestId("txt-value")).toContainText("vixi-verify=");
    await page.getByRole("button", { name: "Check now" }).click();
    await expect(page.getByTestId("domain-verified")).toBeVisible();
    await shot(page, "4-onboarding-domain", info);
    await page.getByRole("button", { name: "Continue" }).click();

    await expect(page.getByTestId("onboarding-step-3")).toBeVisible();
    const popup = page.waitForEvent("popup");
    await page.getByRole("listitem").filter({ hasText: "Slack" }).getByRole("button", { name: "Install" }).click();
    await (await popup).close();
    await expect(page.getByTestId("connected-slack")).toBeVisible();
    await shot(page, "5-onboarding-apps", info);
    await page.getByRole("button", { name: "Continue" }).click();

    await page.getByTestId("ob-kit-security-questionnaire").click();
    await page.getByTestId("ob-kit-weekly-status").click();
    await expect(page.getByText("2/2 picked")).toBeVisible();
    await shot(page, "6-onboarding-kits", info);
    await page.getByRole("button", { name: "Start both" }).click();

    await expect(page.getByTestId("onboarding-step-5")).toBeVisible();
    await page.getByLabel("Email addresses").fill("sam@globex.example, priya@globex.example");
    await page.getByRole("button", { name: "Send invites" }).click();
    await expect(page.getByTestId("seat-picker")).toBeVisible();
    await expect(page.getByTestId("seat-price")).toContainText("Team plan · $20/seat/month");
    await shot(page, "7-onboarding-seats", info);
    await page.getByRole("button", { name: /^Add \d+ seats and invite$/ }).click();
    await expect(page.getByTestId("onboarding-done")).toContainText("2 invites sent");
    await shot(page, "8-onboarding-done", info);

    await page.getByRole("button", { name: "Open your team" }).click();
    await expect(page).toHaveURL(/\/app\/work$/);
    await expect(page.getByTestId("org-name").filter({ visible: true }).first()).toHaveText("Globex Robotics");
    await expect(page.getByRole("navigation", { name: "App" }).filter({ visible: true }).getByRole("link", { name: "Work", exact: true })).toBeVisible();
    await shot(page, "9-work-home", info);
    const billing = await apiAs<{ plan: string; seats: number; interval: string }>(page, "GET", "/v1/orgs/current/billing");
    expect(billing.body).toMatchObject({ plan: "team", seats: 5, interval: "month" });
  });

  test("pricing For teams: the Business plan carries into the seat checkout", async ({ page }, info) => {
    await page.goto("/pricing#teams");
    const cta = page.getByTestId("work-plan-cta-business");
    await expect(cta).toHaveAttribute("href", "/signup?plan=work&tier=business");
    await expect(page.getByTestId("work-plan-cta-enterprise")).toHaveAttribute("href", /\/enterprise$/);
    await cta.click();
    await expect(page.getByTestId("work-intent")).toHaveText(/Business plan/i);
    await signUpHere(page, info, "journey-biz");
    await expect(page).toHaveURL(/\/app\/work\/onboarding\?plan=business&interval=month$/, { timeout: 30_000 });
    await expect(page.getByTestId("onboarding-plan")).toContainText("Business plan");
    await quickWizard(page, "Initech");
    await page.getByLabel("Email addresses").fill("peter@initech.example");
    await page.getByRole("button", { name: "Send invites" }).click();
    await expect(page.getByTestId("seat-price")).toContainText("Business plan · $50/seat/month");
    await shot(page, "pricing-business-seats", info);
    await page.getByRole("button", { name: /^Add \d+ seats and invite$/ }).click();
    await expect(page.getByTestId("onboarding-done")).toBeVisible();
    const billing = await apiAs<{ plan: string }>(page, "GET", "/v1/orgs/current/billing");
    expect(billing.body.plan).toBe("business");
  });

  test("an existing user with an org: sign in from the pilot CTA → Work home", async ({ page, browser }, info) => {
    // Make the account and its org first (another browser), then come back from the site signed out.
    const setup = await newContext(browser, info.project.use as Parameters<typeof newContext>[1]);
    const s = await setup.newPage();
    await s.goto("/signup");
    const email = await signUpHere(s, info, "journey-existing", "Morgan Lee");
    await readyComposer(s);   // a new account lands on the welcome, which hides the composer until it is passed
    await mockPost("/__mock/work/seed", { email, role: "owner" });
    await setup.close();

    await page.goto("/enterprise");
    await page.getByRole("link", { name: "Start a pilot" }).first().click();
    await page.getByRole("main").getByRole("link", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL(/\/signin\?plan=work$/);
    await expect(page.getByRole("heading", { level: 1, name: "Sign in to continue" })).toBeVisible();
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(PASSWORD);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL(/\/app\/work$/, { timeout: 30_000 });
    await expect(page.getByTestId("org-name").filter({ visible: true }).first()).toHaveText("Acme Robotics");
    await shot(page, "existing-org-home", info);
  });

  test("invite link for a brand-new person: join → sign in → create account → accept", async ({ page, browser }, info) => {
    const owner = await (await newContext(browser, info.project.use as Parameters<typeof newContext>[1])).newPage();
    await owner.goto("/signup");
    const ownerEmail = await signUpHere(owner, info, "journey-owner", "Dana Ruiz");
    await readyComposer(owner);   // a new account lands on the welcome, which hides the composer until it is passed
    await mockPost("/__mock/work/seed", { email: ownerEmail, role: "owner" });
    const invitee = uniqueEmail("journey-invitee", info);
    const r = await apiAs<{ invited: unknown[] }>(owner, "POST", "/v1/orgs/current/invites", { emails: [invitee], role: "viewer", groupIds: [] });
    expect(r.status).toBe(201);
    await owner.context().close();
    const { token } = await (await fetch(`${API}/__mock/work/invite-token?email=${encodeURIComponent(invitee)}`)).json() as { token: string };

    // The link in the email, opened by someone without an account.
    await page.goto(`/app/work/join?token=${token}`);
    await expect(page).toHaveURL(/\/signin\?next=%2Fapp%2Fwork%2Fjoin%3Ftoken%3D/);
    await expect(page.getByTestId("invite-note")).toBeVisible();
    await shot(page, "invite-signin", info);
    await page.getByRole("link", { name: "Create an account" }).click();
    await expect(page).toHaveURL(/\/signup\?next=%2Fapp%2Fwork%2Fjoin%3Ftoken%3D/);
    await expect(page.getByTestId("invite-note")).toBeVisible();
    // Invite sign-ups default to an emailed code; this mock run uses the password form.
    const pw = page.getByRole("button", { name: "Password", exact: true });
    if (await pw.isVisible()) await pw.click();
    await page.getByLabel("Name").fill("Sam Patel");
    await page.getByLabel("Email").fill(invitee);
    await page.getByLabel("Password").fill(PASSWORD);
    await page.getByRole("button", { name: "Create my Vixi" }).click();
    await expect(page).toHaveURL(new RegExp(`/app/work/join\\?token=${token}$`), { timeout: 30_000 });
    await shot(page, "invite-join", info);
    await page.getByRole("button", { name: "Accept invite" }).click();
    await expect(page.getByRole("heading", { name: "Welcome to Acme Robotics" })).toBeVisible();
  });

  test("Sign in with SSO: discover by email domain → identity provider → signed in to the org", async ({ page, browser }, info) => {
    const admin = await (await newContext(browser, info.project.use as Parameters<typeof newContext>[1])).newPage();
    await admin.goto("/signup");
    const adminEmail = await signUpHere(admin, info, "journey-sso-admin", "Lee Park");
    await readyComposer(admin);   // a new account lands on the welcome, which hides the composer until it is passed
    await mockPost("/__mock/work/seed", { email: adminEmail, role: "owner" });
    const put = await apiAs(admin, "PUT", "/v1/orgs/current/sso", { kind: "oidc", enforce: false, config: { issuer: "https://acme.okta.com", clientId: "0oa1", clientSecret: "s3cret" } });
    expect(put.status).toBe(200);
    await admin.context().close();

    await page.goto("/signin");
    await page.getByTestId("sso-start").click();
    await expect(page.getByTestId("sso-help")).toBeVisible();
    await page.getByLabel("Email").fill("someone@nowhere.example");
    await page.getByRole("button", { name: "Continue with SSO" }).click();
    await expect(page.getByText("nowhere.example doesn’t use single sign-on with Vixi AI")).toBeVisible();
    await shot(page, "sso-none", info);
    const who = `sso-${Date.now().toString(36)}@acme-robotics.com`;
    await page.getByLabel("Email").fill(who);
    await page.getByRole("button", { name: "Continue with SSO" }).click();
    // The mock identity provider signs the person in and sends them back through /auth/callback.
    await expect(page).toHaveURL(/\/app(\/|$)/, { timeout: 30_000 });
    await expect(page.getByRole("navigation", { name: "App" }).filter({ visible: true }).getByRole("link", { name: "Work", exact: true })).toBeVisible({ timeout: 30_000 });
    const me = await apiAs<{ user: { email: string } }>(page, "GET", "/v1/me");
    expect(me.body.user.email).toBe(who);
    if (!isMobile(info)) await shot(page, "sso-signed-in", info);
  });
});
