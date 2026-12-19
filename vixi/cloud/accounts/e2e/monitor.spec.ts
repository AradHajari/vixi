import { execFileSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { agentContainer, firstUrl, waitFor, waitForMail } from "./stack";

/**
 * The uptime monitor (vixi/cloud/monitor) on the local stack: the public feed through the edge,
 * a check that goes down when its target stops and comes back, webhook and Telegram alerts (to a
 * test double on the edge network, through the same alerts file production uses), history kept
 * across a monitor restart, certificate expiry read from the dev edge certificate, and a canary
 * that wakes a stopped agent through the real edge.
 */

test.describe.configure({ mode: "serial" });

const here = path.dirname(fileURLToPath(import.meta.url));
const DEPLOY = path.resolve(here, "../../deploy");
const SINK_SCRIPT = path.resolve(here, "../../monitor/e2e/sink.mjs");
const FEED = "https://localhost:8443/status.json";
const SINK = "vixi-e2e-alert-sink";
const TARGET = "vixi-e2e-monitor-target";
const PASSWORD = "correct horse battery staple";

function docker(args: string[], env: NodeJS.ProcessEnv = process.env): string {
  return execFileSync("docker", args, { cwd: DEPLOY, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function removeContainer(name: string): void {
  try {
    docker(["rm", "-f", name]);
  } catch {
    // not there
  }
}

/** A copy of the test double (webhook, fake Telegram API, check target) on the edge network. */
function runSink(name: string): void {
  removeContainer(name);
  docker(["run", "-d", "--name", name, "--network", "vixi-edge", "-v", `${SINK_SCRIPT}:/sink.mjs:ro`, "vixi/monitor:dev", "node", "/sink.mjs"]);
}

/** Recreate the monitor with extra settings (shell env wins over .env in compose interpolation). */
function restartMonitor(extra: Record<string, string>): void {
  docker(["compose", "-f", "compose.yaml", "-f", "compose.dev.yaml", "up", "-d", "--no-deps", "--force-recreate", "monitor"],
    { ...process.env, ...extra });
}

function inContainer<T>(container: string, url: string, method = "GET"): T {
  const code = `fetch(${JSON.stringify(url)},{method:${JSON.stringify(method)}}).then(r=>r.text()).then(t=>process.stdout.write(t))`;
  return JSON.parse(docker(["exec", container, "node", "-e", code])) as T;
}

interface Check { id: string; status: string; detail?: string; uptime24h: number | null; checkedAt: string }
interface Feed { status: string; checks: Check[]; incidents: { check: string; endedAt: string | null }[] }
interface Received { channel: string; authorization?: string; body?: { probe: string; kind: string; detail: string }; token?: string; chatId?: string; text?: string }

async function feed(request: APIRequestContext): Promise<{ body: Feed; headers: Record<string, string> }> {
  const res = await request.get(FEED);
  expect(res.status()).toBe(200);
  return { body: (await res.json()) as Feed, headers: res.headers() };
}

const fullFeed = (): Feed => inContainer<Feed>("vixi-monitor-1", "http://127.0.0.1:8080/status/full.json");
/** Alerts about the e2e check (other checks may alert too while the shared stack is rebuilt). */
const received = (): Received[] =>
  inContainer<Received[]>(SINK, "http://127.0.0.1:8080/received").filter(
    (r) => r.body?.probe === "uptime-e2e" || / vixi e2e /.test(r.text ?? ""),
  );

async function checkStatus(request: APIRequestContext, id: string, status: string | RegExp, timeout = 90_000): Promise<Check> {
  let found: Check | undefined;
  await expect
    .poll(async () => {
      // Tolerates the moment the monitor is recreated (Traefik has no route to it for a second).
      const res = await request.get(FEED);
      if (res.status() !== 200) return `HTTP ${res.status()}`;
      found = ((await res.json()) as Feed).checks.find((c) => c.id === id);
      return found?.status ?? "";
    }, { timeout, intervals: [2000] })
    .toMatch(typeof status === "string" ? new RegExp(`^${status}$`) : status);
  if (!found) throw new Error(`no check ${id}`);
  return found;
}

const ALERTS_FILE = path.join(DEPLOY, "dev-monitor", "alerts.env");
const MONITOR_ENV = { MONITOR_INTERVAL_S: "3", MONITOR_EXTRA_CHECKS: `e2e=http://${TARGET}:8080/ok` };

test.beforeAll(() => {
  runSink(SINK);
  runSink(TARGET);
  // Same keys as production's /etc/hermes/alerts.env; TELEGRAM_API_URL points Telegram at the double.
  writeFileSync(ALERTS_FILE, [
    `ALERT_WEBHOOK_URL=http://${SINK}:8080/hook`,
    "ALERT_WEBHOOK_TOKEN=e2e-webhook-token",
    "TELEGRAM_BOT_TOKEN=123456:e2e-bot-token",
    "TELEGRAM_CHAT_ID=4242",
    `TELEGRAM_API_URL=http://${SINK}:8080`,
    "",
  ].join("\n"));
  restartMonitor(MONITOR_ENV);
});

test.afterAll(() => {
  writeFileSync(ALERTS_FILE, "");
  restartMonitor({});
  removeContainer(SINK);
  removeContainer(TARGET);
});

test("the public feed is served through the edge, with CORS and only service details", async ({ request }) => {
  const e2e = await checkStatus(request, "e2e", "up");
  expect(e2e.detail).toBe("HTTP 200");
  const { body, headers } = await feed(request);
  expect(headers["access-control-allow-origin"]).toBe("*");
  expect(headers["cache-control"]).toContain("max-age=30");
  expect(body.status).toBe("up");
  for (const id of ["app", "models", "disk", "memory"]) expect(body.checks.map((c) => c.id)).toContain(id);
  expect(body.checks.find((c) => c.id === "models")?.detail).toBe("HTTP 401");
  expect(body.checks.find((c) => c.id === "disk")?.detail).toBeUndefined();
  // The full feed (every detail) has no public route.
  expect((await request.get("https://localhost:8443/status/full.json")).status()).toBe(404);
});

test("certificate expiry is read from the edge certificate", () => {
  const cert = new X509Certificate(readFileSync(path.join(DEPLOY, "dev-ca", "edge.pem")));
  const day = new Date(cert.validTo).toISOString().slice(0, 10);
  const app = fullFeed().checks.find((c) => c.id === "cert-app-localhost-8443");
  expect(app?.status).toBe("up");
  expect(app?.detail).toContain(`expires ${day}`);
});

test("a stopped target goes down and alerts on both channels; history survives a restart; recovery alerts", async ({ request }) => {
  docker(["stop", TARGET]);
  const down = await checkStatus(request, "e2e", "down");
  expect(down.detail).toMatch(/ENOTFOUND|ECONNREFUSED|EAI_AGAIN|timed out/);
  await expect.poll(() => received().filter((r) => r.channel === "telegram").length, { timeout: 30_000 }).toBe(1);
  const hook = received().find((r) => r.channel === "webhook");
  const tg = received().find((r) => r.channel === "telegram");
  if (!hook || !tg) throw new Error("both channels should have the alert");
  expect(hook.authorization).toBe("Bearer e2e-webhook-token");
  expect(hook.body?.probe).toBe("uptime-e2e");
  expect(hook.body?.kind).toBe("down");
  expect(hook.body?.detail).toMatch(/^localhost vixi e2e DOWN: /);
  expect(tg.token).toBe("123456:e2e-bot-token");
  expect(tg.chatId).toBe("4242");
  expect(tg.text).toMatch(/^FAILED: localhost vixi e2e DOWN: /);
  // Still down on the next rounds: no duplicate alert.
  await new Promise((r) => setTimeout(r, 8000));
  expect(received()).toHaveLength(2);

  // Restart the monitor: the open incident, the alert state and the uptime history are on its volume.
  const before = (await feed(request)).body;
  expect(before.incidents.find((i) => i.check === "e2e")?.endedAt).toBeNull();
  docker(["restart", "vixi-monitor-1"]);
  await expect.poll(async () => (await request.get(FEED)).status(), { timeout: 60_000 }).toBe(200);
  const after = (await feed(request)).body;
  expect(after.checks.find((c) => c.id === "e2e")?.status).toBe("down");
  expect(after.checks.find((c) => c.id === "e2e")?.uptime24h).toBeLessThan(100);
  expect(after.incidents.find((i) => i.check === "e2e")?.endedAt).toBeNull();

  docker(["start", TARGET]);
  await checkStatus(request, "e2e", "up");
  await expect.poll(() => received().length, { timeout: 30_000 }).toBe(4);
  const recovered = received().slice(2);
  expect(recovered.find((r) => r.channel === "webhook")?.body?.kind).toBe("recovered");
  expect(recovered.find((r) => r.channel === "telegram")?.text).toMatch(/^OK: localhost vixi e2e ok again: HTTP 200/);
  expect((await feed(request)).body.incidents.find((i) => i.check === "e2e")?.endedAt).not.toBeNull();
});

test("a 503 from a target is down too (the double's failure switch)", async ({ request }) => {
  inContainer(TARGET, "http://127.0.0.1:8080/control/fail", "POST");
  expect((await checkStatus(request, "e2e", "down")).detail).toBe("HTTP 503");
  inContainer(TARGET, "http://127.0.0.1:8080/control/ok", "POST");
  await checkStatus(request, "e2e", "up");
});

test("the canary wakes a stopped agent through the edge", async ({ browser, request }) => {
  const run = Date.now().toString(36);
  const who = { name: "Canary", email: `canary+${run}@example.com` };
  const page = await (await browser.newContext({ ignoreHTTPSErrors: true })).newPage();
  await page.goto("/sign-up");
  await page.getByLabel("Name").fill(who.name);
  await page.getByLabel("Email").fill(who.email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/\/verify/);
  await page.goto(firstUrl((await waitForMail(who.email, /confirm/i)).text));
  await expect(page.getByRole("heading", { name: /Setting up your Vixi|Hi Canary/ })).toBeVisible();
  const me = (await (await page.request.get("/api/me/agent")).json()) as { url: string };
  const slug = new URL(me.url).hostname.split(".")[0] ?? "";
  await page.context().close();
  const c = await waitFor("canary agent running", () => {
    const found = agentContainer(slug);
    return found?.state === "running" ? found : null;
  }, 240_000);

  // Asleep, as Sablier leaves an idle agent: the canary's request must wake it.
  docker(["stop", c.name]);
  restartMonitor({ ...MONITOR_ENV, MONITOR_CANARY_URL: `${me.url}/api/health`, MONITOR_CANARY_INTERVAL_S: "600" });
  // Up within a minute, degraded when slower: either way it woke.
  const canary = await checkStatus(request, "canary", /^(up|degraded)$/, 240_000);
  expect(canary.detail).toMatch(/woke and answered in [\d.]+ s/);
  expect(agentContainer(slug)?.state).toBe("running");
});
