import { expect, test, type Browser, type Page } from "@playwright/test";
import {
  agentContainer,
  agentIp,
  canConnectFrom,
  edgeCanReach,
  execIn,
  firstUrl,
  inspectAgent,
  modelReply,
  networkGateway,
  resolves,
  startHostListener,
  stopHostListener,
  tcpOpen,
  waitFor,
  waitForMail,
} from "./stack";

/**
 * The whole P1 path on the local stack, in order: sign up, verify by email (console mailer),
 * provisioning, OIDC into the agent's chat UI, a second user refused by the first user's agent,
 * then sleep and wake.
 */

test.describe.configure({ mode: "serial" });

const run = Date.now().toString(36);
const PASSWORD = "correct horse battery staple";
const owner = { name: "Ada Lovelace", email: `ada+${run}@example.com` };
const intruder = { name: "Mallory", email: `mallory+${run}@example.com` };
let agentUrl = "";
let slug = "";

async function signUpAndVerify(page: Page, who: { name: string; email: string }): Promise<void> {
  await page.goto("/sign-up");
  await page.getByLabel("Name").fill(who.name);
  await page.getByLabel("Email").fill(who.email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/\/verify/);
  const mail = await waitForMail(who.email, /confirm/i);
  await page.goto(firstUrl(mail.text));
}

const onAgent = (u: URL) => u.hostname.endsWith(".agents.localhost");

/**
 * From the launcher to the agent: it opens by itself after a wait (provisioning, waking) and
 * shows "Open Vixi" when the agent was already running.
 */
async function openVixi(page: Page): Promise<void> {
  const button = page.getByRole("link", { name: "Open Vixi" });
  await expect
    .poll(async () => onAgent(new URL(page.url())) || (await button.isVisible()), { timeout: 240_000, intervals: [1000] })
    .toBe(true);
  if (!onAgent(new URL(page.url()))) await button.click();
  await page.waitForURL(onAgent, { timeout: 240_000, waitUntil: "commit" });
}

async function newPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
  return ctx.newPage();
}

test("sign up, verify by email, and get a Vixi provisioned", async ({ browser }) => {
  const page = await newPage(browser);
  await signUpAndVerify(page, owner);
  // Verified and signed in: the launcher creates the agent and opens it when ready.
  await expect(page.getByRole("heading", { name: /Setting up your Vixi|Hi Ada/ })).toBeVisible();
  const me = (await (await page.request.get("/api/me/agent")).json()) as { url: string };
  agentUrl = me.url;
  slug = new URL(agentUrl).hostname.split(".")[0] ?? "";
  expect(agentUrl).toMatch(/^https:\/\/[a-z0-9-]+\.agents\.localhost:8443$/);

  const c = await waitFor("agent container running", () => {
    const found = agentContainer(slug);
    return found?.state === "running" ? found : null;
  }, 180_000);
  const info = inspectAgent(c.name);
  expect(info.ports).toEqual({});
  expect(info.networks).toEqual(["vixi-agents"]);
  expect(info.memory).toBeGreaterThan(0);
  expect(info.capDrop).toContain("NET_RAW");
  // The agents network reaches LiteLLM but not Postgres or the accounts service.
  const py = (code: string) => execIn(c.name, ["/opt/hermes/.venv/bin/python3", "-c", code]);
  const connect = (host: string, port: number) =>
    py(`import socket; socket.create_connection(("${host}", ${port}), timeout=3); print("open")`);
  expect(connect("litellm", 4000).ok).toBe(true);
  expect(connect("postgres", 5432).ok).toBe(false);
  expect(connect("accounts-web", 3000).ok).toBe(false);
  // Close the tab: the launcher would open the agent, and an open web app keeps it awake.
  await page.context().close();
});

async function signIn(page: Page, who: { email: string }): Promise<void> {
  await page.goto("/sign-in");
  await page.getByLabel("Email").first().fill(who.email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/app\.localhost:8443\/$/);
}

/** The upstream web app's chat shell (behind the agent's OIDC sign-in). */
async function expectChatUi(page: Page): Promise<void> {
  // A waking agent shows Sablier's Vixi page first, which reloads until the agent answers.
  await expect(page.getByRole("button", { name: "Chats", exact: true })).toBeVisible({ timeout: 240_000 });
  expect(new URL(page.url()).origin).toBe(agentUrl);
}

test("open the agent: OIDC sign-in completes and the chat UI loads", async ({ browser }) => {
  const page = await newPage(browser);
  await signIn(page, owner);
  await openVixi(page);
  await expectChatUi(page);
  await page.screenshot({ path: "test-results/e2e-chat-ui.png" });
  // The agent's own session came from the OIDC sign-in on app.localhost.
  const cookies = await page.context().cookies(agentUrl);
  expect(cookies.length).toBeGreaterThan(0);
  await page.context().close();
});

test("a second user is refused by the first user's agent", async ({ browser }) => {
  const page = await newPage(browser);
  await signUpAndVerify(page, intruder);
  await page.goto(agentUrl);
  await expect(page.getByText(/belongs to a different Vixi AI account/)).toBeVisible({ timeout: 120_000 });
  await expect(page.getByRole("button", { name: "Chats", exact: true })).toHaveCount(0);
  await page.screenshot({ path: "test-results/e2e-refused.png" });
  // Nor can the intruder's own session reach the owner's agent API.
  const res = await page.request.get(`${agentUrl}/api/sessions`, { maxRedirects: 0 });
  expect([401, 302, 303, 307, 403]).toContain(res.status());
  await page.context().close();
});

/** Wake a user's agent through the Vixi API and return its slug once the container answers. */
async function awakeAgent(browser: Browser, who: { email: string }): Promise<string> {
  const page = await newPage(browser);
  await signIn(page, who);
  const info = (await (await page.request.get("/api/me/agent")).json()) as { url: string };
  const s = new URL(info.url).hostname.split(".")[0] ?? "";
  await expect
    .poll(async () => (await page.request.post("/api/me/agent/wake", { timeout: 120_000 })).status(), { timeout: 240_000, intervals: [2000] })
    .toBe(200);
  await page.context().close();
  const c = agentContainer(s);
  if (!c) throw new Error(`no container for ${s}`);
  await waitFor(`${s} listening`, () => edgeCanReach(agentIp(c.name), 9120), 180_000, 3000);
  return s;
}

test("agents cannot reach each other, only the edge and the model proxy", async ({ browser }) => {
  const a = agentContainer(await awakeAgent(browser, owner));
  const b = agentContainer(await awakeAgent(browser, intruder));
  if (!a || !b) throw new Error("both agents must exist");
  const ipA = agentIp(a.name);
  const ipB = agentIp(b.name);
  expect(ipA).not.toBe(ipB);
  // Positive control: the edge (Traefik) reaches both agents' web apps.
  expect(edgeCanReach(ipA, 9120)).toBe(true);
  expect(edgeCanReach(ipB, 9120)).toBe(true);
  // Agent to agent, both ways, by address: refused.
  expect(tcpOpen(a.name, ipB, 9120)).toBe(false);
  expect(tcpOpen(b.name, ipA, 9120)).toBe(false);
  // Still allowed: the edge (the issuer for OIDC) and the model proxy, with the agent's own key.
  expect(tcpOpen(a.name, "172.30.0.2", 8443)).toBe(true);
  expect(tcpOpen(a.name, "litellm", 4000)).toBe(true);
  expect(modelReply(a.name)).toMatch(/Vixi/);
  // And the internet (DNS and egress), as before.
  expect(tcpOpen(a.name, "one.one.one.one", 443)).toBe(true);
});

test("agents cannot reach services on the host itself", async ({ browser }) => {
  const a = agentContainer(await awakeAgent(browser, owner));
  if (!a) throw new Error("agent must exist");
  const port = 18999;
  const agentsGateway = networkGateway("vixi-agents");
  const edgeGateway = networkGateway("vixi-edge");
  startHostListener(port);
  try {
    // Positive control: the listener answers on the host, seen from another Docker network.
    await waitFor("host listener", () => canConnectFrom("vixi-edge", edgeGateway, port), 30_000, 1000);
    // From an agent: neither the agents bridge gateway nor any other host address.
    expect(tcpOpen(a.name, agentsGateway, port)).toBe(false);
    expect(tcpOpen(a.name, edgeGateway, port)).toBe(false);
    // DNS (Docker's resolver in the agent's own namespace, internal and external names) and egress still work.
    expect(resolves(a.name, "litellm")).toBe(true);
    expect(resolves(a.name, "example.com")).toBe(true);
    expect(tcpOpen(a.name, "one.one.one.one", 443)).toBe(true);
    // And so do the edge and the model proxy.
    expect(tcpOpen(a.name, "172.30.0.2", 8443)).toBe(true);
    expect(modelReply(a.name)).toMatch(/Vixi/);
  } finally {
    stopHostListener();
  }
});

test("the agent sleeps when idle and wakes on the next request", async ({ browser }) => {
  // VIXI_AGENT_SESSION_DURATION is 1m in the e2e .env, and every tab on the agent is closed.
  await waitFor("agent asleep", () => agentContainer(slug)?.state === "exited", 5 * 60_000, 3000);
  const page = await newPage(browser);
  await signIn(page, owner);
  await page.goto(agentUrl);
  // Sablier's branded page (or the launcher's wake) while the container starts again.
  await expectChatUi(page);
  expect(agentContainer(slug)?.state).toBe("running");
  await page.context().close();
});
