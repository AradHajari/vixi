import { execFileSync } from "node:child_process";
import { gzipSync } from "node:zlib";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { agentContainer, firstUrl, modelReply, waitFor, waitForMail } from "./stack";

/**
 * The admin console and the allowance meter on the local stack. Needs the dev .env's
 * VIXI_ADMIN_EMAILS to include ADMIN.email (vixi/cloud/deploy/README.md "Admin console"), and the
 * diagnostics bucket (compose.dev.yaml's dev-s3) for the diagnostics step.
 */

test.describe.configure({ mode: "serial" });

const run = Date.now().toString(36);
const PASSWORD = "correct horse battery staple";
const ADMIN = { name: "Ops Admin", email: process.env.E2E_ADMIN_EMAIL ?? "admin-e2e@example.com" };
const member = { name: "Grace Hopper", email: `grace+${run}@example.com` };
let slug = "";

async function newPage(browser: Browser): Promise<Page> {
  return (await browser.newContext({ ignoreHTTPSErrors: true })).newPage();
}

async function signUp(page: Page, who: { name: string; email: string }): Promise<void> {
  await page.goto("/sign-up");
  await page.getByLabel("Name").fill(who.name);
  await page.getByLabel("Email").fill(who.email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/\/verify/);
  await page.goto(firstUrl((await waitForMail(who.email, /confirm/i)).text));
}

async function signIn(page: Page, who: { email: string }): Promise<boolean> {
  await page.goto("/sign-in");
  await page.getByLabel("Email").first().fill(who.email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  return page
    .waitForURL(/app\.localhost:8443\/$/, { timeout: 10_000 })
    .then(() => true)
    .catch(() => false);
}

/** The admin account is fixed (it must be on the allowlist), so it is created on the first run only. */
async function adminPage(browser: Browser): Promise<Page> {
  const page = await newPage(browser);
  if (!(await signIn(page, ADMIN))) await signUp(page, ADMIN);
  return page;
}

function meterText(html: string): string {
  const m = /data-testid="usage-meter-text"[^>]*>([\s\S]*?)<\/p>/.exec(html);
  return (m?.[1] ?? "").replace(/<!--.*?-->|<[^>]+>/g, "").replace(/&#x27;/g, "'").trim();
}

function containerInfo(name: string): { state: string; startedAt: string } {
  const out = execFileSync("docker", ["inspect", "-f", "{{.State.Status}}|{{.State.StartedAt}}", name], { encoding: "utf8" }).trim();
  const [state = "", startedAt = ""] = out.split("|");
  return { state, startedAt };
}

test("a member's agent runs and uses its model allowance; the home page meter shows it", async ({ browser }) => {
  const page = await newPage(browser);
  await signUp(page, member);
  await expect(page.getByRole("region", { name: "Today's allowance" })).toBeVisible();
  await expect(page.getByTestId("usage-meter-text")).toHaveText("$0.00 of $0.50 used today");
  await expect(page.getByText(/Resets every day at 00:00 UTC, in /)).toBeVisible();

  const info = (await (await page.request.get("/api/me/agent")).json()) as { url: string };
  slug = new URL(info.url).hostname.split(".")[0] ?? "";
  const c = await waitFor("agent running", () => (agentContainer(slug)?.state === "running" ? agentContainer(slug) : null), 240_000);
  // Real completions with the agent's own virtual key. Mock models record about $0.00001 each and
  // usage is reported to four decimal places, so a handful are needed for the meter to move.
  for (let i = 0; i < 6; i++) expect(modelReply(c.name)).toMatch(/Vixi/);
  // LiteLLM writes spend in batches: re-fetch the (server-rendered) home page until the meter moves.
  // Fetched rather than navigated: the launcher on that page opens the agent once it is ready.
  await expect.poll(async () => meterText(await (await page.request.get("/")).text()), { timeout: 120_000, intervals: [3000] }).toBe(
    "under $0.01 of $0.50 used today",
  );
  await page.goto("/");
  await expect(page.getByTestId("usage-meter-text")).toHaveText("under $0.01 of $0.50 used today");
  await page.screenshot({ path: "test-results/e2e-usage-meter.png" });
  await page.context().close();
});

test("the admin console is a 404 for anyone not on the allowlist", async ({ browser }) => {
  const page = await newPage(browser);
  expect(await signIn(page, member)).toBe(true);
  for (const path of ["/admin", "/admin/users", `/admin/instances/${slug}`]) {
    const res = await page.goto(path);
    expect(res?.status(), path).toBe(404);
  }
  const post = await page.request.post(`/api/admin/instances/${slug}/restart`, { headers: { origin: "https://app.localhost:8443" } });
  expect(post.status()).toBe(404);
  await page.context().close();
});

test("an admin sees health, users, plans and model spend", async ({ browser }) => {
  const page = await adminPage(browser);
  await page.goto("/admin");
  await expect(page.getByRole("heading", { name: "System health" })).toBeVisible();
  await expect(page.getByText("Every platform service answers.")).toBeVisible();
  for (const service of ["Database", "Model proxy (LiteLLM)", "Sleep and wake (Sablier)", "Provisioner"]) {
    await expect(page.getByRole("row", { name: new RegExp(service.replace(/[()]/g, "\\$&")) })).toContainText("ok");
  }
  await expect(page.getByRole("row", { name: /instance\.sync/ })).toBeVisible();

  await page.goto(`/admin/users?q=${encodeURIComponent(member.email)}`);
  const row = page.getByRole("row", { name: new RegExp(member.email.replace(/[.+]/g, "\\$&")) });
  await expect(row).toContainText("free");
  await expect(row).toContainText(slug);

  await page.goto("/admin/plans");
  await expect(page.getByRole("row", { name: /Free/ })).toContainText("$0.50 USD");

  await page.goto("/admin/spend");
  const spend = page.getByRole("row", { name: new RegExp(member.email.replace(/[.+]/g, "\\$&")) });
  await expect(spend).toBeVisible();
  // Mock completions cost fractions of a cent: shown to four places, so non-zero.
  await expect(spend.getByRole("cell").nth(1)).not.toHaveText("$0.0000");
  await page.screenshot({ path: "test-results/e2e-admin-spend.png", fullPage: true });
  await page.context().close();
});

test("an admin tails logs, sleeps, wakes and restarts a real agent, and each action is audited", async ({ browser }) => {
  const page = await adminPage(browser);
  page.on("dialog", (d) => void d.accept());
  const name = `vixi-agent-${slug}`;
  const open = () => page.goto(`/admin/instances/${slug}`);

  await open();
  await page.getByRole("button", { name: "Wake" }).click();
  await expect(page.getByText(/Awake\.|Waking/)).toBeVisible({ timeout: 60_000 });
  await waitFor("running", () => containerInfo(name).state === "running", 120_000);
  await open();
  await expect(page.getByRole("row", { name: /^State/ })).toContainText("running");
  await expect(page.getByRole("row", { name: /^Memory/ })).toContainText(/MB of 2\.0 GB/);
  await expect(page.getByTestId("agent-logs")).not.toHaveText(/^(No container\.|\(no output\))$/);

  await page.getByRole("button", { name: "Sleep" }).click();
  await expect(page.getByText("Asleep.")).toBeVisible({ timeout: 60_000 });
  expect(containerInfo(name).state).toBe("exited");
  // Sablier must not bring it straight back.
  await new Promise((r) => setTimeout(r, 15_000));
  expect(containerInfo(name).state).toBe("exited");

  await page.getByRole("button", { name: "Wake" }).click();
  await expect(page.getByText(/Awake\.|Waking/)).toBeVisible({ timeout: 60_000 });
  await waitFor("woken", () => containerInfo(name).state === "running", 120_000);

  const before = containerInfo(name).startedAt;
  await page.getByRole("button", { name: "Restart" }).click();
  await expect(page.getByText("Restarted.")).toBeVisible({ timeout: 60_000 });
  const after = containerInfo(name);
  expect(after.state).toBe("running");
  expect(after.startedAt).not.toBe(before);

  await page.goto(`/admin/audit?user=${encodeURIComponent(member.email)}&action=admin.instance`);
  for (const action of ["admin.instance.wake", "admin.instance.sleep", "admin.instance.restart"]) {
    await expect(page.getByRole("cell", { name: action }).first()).toBeVisible();
  }
  await page.screenshot({ path: "test-results/e2e-admin-audit.png", fullPage: true });
  await page.context().close();
});

test("a diagnostics report a member sends is readable by an admin only, and viewing it is audited", async ({ browser }) => {
  const memberPage = await newPage(browser);
  expect(await signIn(memberPage, member)).toBe(true);
  const marker = `e2e-diagnostics-${run}`;
  const bundle = gzipSync(
    JSON.stringify({ format: "hermes-debug-share/1", redacted: true, created: new Date().toISOString(), files: { report: `report ${marker}`, "agent.log": "line one\nline two" } }),
  );
  // The real upload flow (upstream's client contract): ask for a URL, then PUT the bundle.
  const ticketRes = await memberPage.request.post("/api/diagnostics/upload-url", { data: { contentType: "application/gzip", sizeBytes: bundle.length } });
  expect(ticketRes.status(), await ticketRes.text()).toBe(200);
  const ticket = (await ticketRes.json()) as { id: string; uploadUrl: string; viewUrl: string };
  expect(ticket.viewUrl).toBe(`https://app.localhost:8443/admin/diagnostics/${ticket.id}`);
  const put = await memberPage.request.put(ticket.uploadUrl, { data: bundle, headers: { "content-type": "application/gzip" } });
  expect(put.status(), await put.text()).toBeLessThan(300);
  expect((await memberPage.goto(ticket.viewUrl))?.status()).toBe(404);
  await memberPage.context().close();

  const page = await adminPage(browser);
  await page.goto("/admin/diagnostics");
  await page.getByRole("row", { name: new RegExp(member.email.replace(/[.+]/g, "\\$&")) }).getByRole("link", { name: "Open" }).first().click();
  await expect(page).toHaveURL(ticket.viewUrl);
  await expect(page.getByText(`report ${marker}`)).toBeVisible();
  await expect(page.getByRole("row", { name: /Redacted before upload/ })).toContainText("yes");
  await page.getByText("agent.log").click();
  await expect(page.getByText("line two")).toBeVisible();
  const dl = await page.request.get(`/api/admin/diagnostics/${ticket.id}/download`);
  expect(Buffer.from(await dl.body()).equals(bundle)).toBe(true);

  await page.goto(`/admin/audit?user=${encodeURIComponent(member.email)}&action=admin.diagnostics`);
  await expect(page.getByRole("cell", { name: "admin.diagnostics.viewed" }).first()).toBeVisible();
  await expect(page.getByRole("cell", { name: "admin.diagnostics.downloaded" }).first()).toBeVisible();
  await page.context().close();
});
