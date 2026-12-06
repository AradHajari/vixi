import { expect, test, type Browser, type Page } from "@playwright/test";
import { agentContainer, execIn, firstUrl, waitFor, waitForMail } from "./stack";

/**
 * Teams on the local stack with the mock IdP overlay (compose.sso-dev.yaml): create a team, invite
 * and accept, set guardrails and a team skill, see them inside the member's real agent container,
 * sign in with single sign-on through the mock IdP, and read it all back in the activity log.
 */

test.describe.configure({ mode: "serial" });

const run = Date.now().toString(36);
const PASSWORD = "correct horse battery staple";
const DOMAIN = `acme-${run}.test`;
const IDP = process.env.E2E_MOCK_IDP_URL ?? "http://localhost:9400";
// s6's tools live in /command, which is not on `docker exec`'s PATH (docker/hermes-exec-shim.sh). A bare name
// fails to start, which made the "cannot loosen it" check below pass for the wrong reason.
const S6_SETUIDGID = "/command/s6-setuidgid";
const owner = { name: "Olivia Owner", email: `owner@${DOMAIN}` };
const alice = { name: "Alice Member", email: `alice@${DOMAIN}` };
const carol = { email: `carol@${DOMAIN}`, name: "Carol SSO" };
const team = `Acme ${run}`;
const skill = `expense-reports-${run}`;

let ownerPage: Page;

async function newPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
  return ctx.newPage();
}

async function signUpAndVerify(page: Page, who: { name: string; email: string }, next?: string): Promise<void> {
  await page.goto(next ? `/sign-up?next=${encodeURIComponent(next)}` : "/sign-up");
  await page.getByLabel("Name").fill(who.name);
  await page.getByLabel("Email").fill(who.email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/\/verify/);
  const mail = await waitForMail(who.email, /confirm/i);
  await page.goto(firstUrl(mail.text));
}

async function control(path: string, body: unknown): Promise<void> {
  const res = await fetch(`${IDP}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`mock IdP ${path}: ${res.status}`);
}

test("an owner creates a team and invites a member, who accepts", async ({ browser }) => {
  ownerPage = await newPage(browser);
  await signUpAndVerify(ownerPage, owner);
  await ownerPage.goto("/org");
  await ownerPage.getByLabel("Team name").fill(team);
  await ownerPage.getByRole("button", { name: "Create team" }).click();
  await expect(ownerPage.getByRole("heading", { name: team })).toBeVisible();

  await ownerPage.getByLabel("Email", { exact: true }).fill(alice.email);
  await ownerPage.getByRole("button", { name: "Send invitation" }).click();
  await expect(ownerPage.getByText(`Invitation sent to ${alice.email}`)).toBeVisible();
  const invite = firstUrl((await waitForMail(alice.email, /invited you to/)).text);

  const page = await newPage(browser);
  await signUpAndVerify(page, alice);
  await page.goto(invite);
  await page.getByRole("button", { name: "Join the team" }).click();
  await expect(page).toHaveURL(/\/org$/);
  await expect(page.getByRole("heading", { name: team })).toBeVisible();
  // Members see the guardrails, not the admin tools.
  await expect(page.getByRole("button", { name: "Send invitation" })).toHaveCount(0);
  await page.context().close();
});

test("guardrails and a team skill reach the member's agent", async ({ browser }) => {
  await ownerPage.goto("/org");
  await ownerPage.getByLabel("Always ask").check();
  await ownerPage.getByLabel("Terminal and processes").check();
  await ownerPage.getByRole("button", { name: "Save guardrails" }).click();
  await expect(ownerPage.getByText(/Saved\. Members/)).toBeVisible();

  await ownerPage.getByRole("button", { name: "Add a team skill" }).click();
  await ownerPage.getByLabel("Name", { exact: true }).fill(skill);
  await ownerPage.getByLabel("When to use it").fill("How Acme files expense reports and who approves them.");
  await ownerPage.getByLabel("Instructions").fill("File them in the finance tool. Finance approves within two days.");
  await ownerPage.getByRole("button", { name: "Add skill" }).click();
  await expect(ownerPage.getByRole("list", { name: "Team skills" }).getByText(skill)).toBeVisible();

  // Alice opens Vixi: her agent is provisioned with the team's policy.
  const page = await newPage(browser);
  await page.goto("/sign-in");
  await page.getByLabel("Email").first().fill(alice.email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/app\.localhost:8443\/$/);
  const me = (await (await page.request.get("/api/me/agent")).json()) as { url: string };
  const slug = new URL(me.url).hostname.split(".")[0] ?? "";
  await page.context().close();

  const container = await waitFor(
    "member agent running with the team policy",
    () => {
      const c = agentContainer(slug);
      if (c?.state !== "running") return null;
      const managed = execIn(c.name, ["cat", "/etc/hermes/config.yaml"]);
      return managed.ok && /mode: manual/.test(managed.out) && /terminal/.test(managed.out) ? c : null;
    },
    300_000,
  );
  // Upstream's own loaders, as the agent's user, see the pinned policy and the team skill.
  const check = execIn(container.name, [
    S6_SETUIDGID,
    "hermes",
    "/opt/hermes/.venv/bin/python3",
    "-c",
    [
      "import sys, json; sys.path.insert(0, '/opt/hermes')",
      "from hermes_cli.config import load_config",
      "from tools.skills_tool import find_all_skills",
      "c = load_config()",
      "print(json.dumps({'mode': c['approvals']['mode'], 'off': c['agent']['disabled_toolsets'], 'skills': [s['name'] for s in find_all_skills()]}))",
    ].join("\n"),
  ]);
  expect(check.ok, check.out).toBe(true);
  const seen = JSON.parse(check.out.trim().split("\n").at(-1) ?? "{}") as { mode: string; off: string[]; skills: string[] };
  expect(seen.mode).toBe("manual");
  expect(seen.off).toContain("terminal");
  await waitFor("team skill on the shared volume", () => execIn(container.name, ["test", "-f", `/opt/vixi/team/skills/${skill}/SKILL.md`]).ok, 120_000);
  const skills = execIn(container.name, [
    S6_SETUIDGID,
    "hermes",
    "/opt/hermes/.venv/bin/python3",
    "-c",
    "import sys; sys.path.insert(0, '/opt/hermes'); from tools.skills_tool import find_all_skills; print([s['name'] for s in find_all_skills()])",
  ]);
  expect(skills.out).toContain(skill);
  // The member's agent cannot loosen it.
  const loosen = execIn(container.name, [S6_SETUIDGID, "hermes", "sh", "-c", "echo x >> /etc/hermes/config.yaml"]);
  expect(loosen.ok).toBe(false);
  expect(loosen.out).toMatch(/Permission denied/);
});

test("single sign-on: connect the mock IdP, verify the domain, and sign in with it", async ({ browser }) => {
  await ownerPage.goto("/org");
  const sso = ownerPage.getByRole("form", { name: "Connect an identity provider" });
  await sso.getByLabel("Email domain").fill(DOMAIN);
  await sso.getByLabel("Issuer URL").fill(IDP);
  await sso.getByLabel("Client ID").fill("vixi-test-client");
  await sso.getByLabel("Client secret").fill("vixi-test-secret");
  await sso.getByRole("button", { name: "Connect" }).click();
  await expect(ownerPage.getByText("Domain not verified yet")).toBeVisible();

  await ownerPage.getByRole("button", { name: `Verify ${DOMAIN}` }).click();
  const name = (await ownerPage.locator("code").filter({ hasText: `_vixi-sso-` }).textContent())?.trim() ?? "";
  const value = (await ownerPage.getByText("Value:").locator("code").textContent())?.trim() ?? "";
  expect(name).toBe(`_vixi-sso-${DOMAIN.replace(/[^a-z0-9]+/g, "-")}.${DOMAIN}`);
  await control("/control/txt", { name, value });
  await ownerPage.getByRole("button", { name: "Check DNS" }).click();
  await expect(ownerPage.getByText("Active")).toBeVisible();

  await control("/control/identity", carol);
  const page = await newPage(browser);
  await page.goto("/sign-in");
  await page.getByRole("button", { name: "Sign in with single sign-on" }).click();
  await page.getByLabel("Work email").fill(carol.email);
  await page.getByRole("button", { name: "Continue with single sign-on" }).click();
  await expect(page).toHaveURL(/app\.localhost:8443\/$/, { timeout: 60_000 });
  await page.goto("/org");
  await expect(page.getByRole("heading", { name: team })).toBeVisible();
  await expect(page.getByText("a member of this team")).toBeVisible();
  await page.context().close();
});

test("the activity log shows sign-ins, membership, guardrails and the agent update", async () => {
  await ownerPage.goto("/org");
  const log = ownerPage.getByRole("list", { name: "Activity log" });
  for (const action of ["org.created", "member.invited", "member.joined", "policy.updated", "team_skill.created", "sso.provider_registered", "sso.domain_verified"]) {
    await expect(log.locator(`[data-action="${action}"]`).first()).toBeVisible();
  }
  await expect(log.locator('[data-action="auth.sign_in"]').filter({ hasText: "with sso" }).first()).toBeVisible();
  await expect(log.locator('[data-action="agent.policy_applied"]').first()).toBeVisible();
  await ownerPage.screenshot({ path: "test-results/e2e-org-activity.png", fullPage: true });
  await ownerPage.context().close();
});
