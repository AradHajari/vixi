import { execFileSync } from "node:child_process";
import { expect, test, type Page } from "@playwright/test";
import { agentContainer, firstUrl, waitFor, waitForMail } from "./stack";

/**
 * Vixi's replacements for the Nous services upstream's clients call, on the local stack, driven by upstream's own
 * client code inside a real agent container (vixi/agent:dev built from this checkout):
 *
 * - Telegram "Create with QR": the agent's pairing client -> /v1/telegram/pairings; telegram-mock (compose.dev.yaml)
 *   plays Telegram, delivering the managed_bot update to the webhook through Traefik; the agent's poll gets the new
 *   bot's token once, and Vixi keeps none.
 * - Diagnostics: `vixi debug share --vixi` in the agent uploads its redacted bundle, authenticated with the agent's
 *   instance token, to the private bucket (compose.dev.yaml dev-s3); admin.spec.ts covers reading it in /admin.
 * - Usage stats: upstream's shared-metrics transport posts a package to /v1/telemetry, which keeps only daily
 *   totals per metric.
 */

test.describe.configure({ mode: "serial" });

const run = Date.now().toString(36);
const PASSWORD = "correct horse battery staple";
const who = { name: "Ada Lovelace", email: `ada+ops-${run}@example.com` };
const MOCK = "http://127.0.0.1:18081";
const PY = "/opt/hermes/.venv/bin/python3";
let agent = "";
let user = "";

function docker(args: string[], input?: string): string {
  return execFileSync("docker", args, { encoding: "utf8", input, maxBuffer: 16 * 1024 * 1024 });
}

function sql(query: string): string {
  return docker(["exec", "vixi-postgres-1", "psql", "-U", "vixi", "-d", "vixi", "-tAc", query]).trim();
}

/**
 * A command in the agent as the gateway runs: its user (the owner of its home), from /opt/hermes, with the s6
 * container environment (which, in dev, points Python at the trust store holding the dev CA).
 */
function inAgent(args: string[], input?: string): string {
  const withContainerEnv = 'for f in /run/s6/container_environment/*; do export "${f##*/}=$(cat "$f")"; done; exec "$@"';
  return docker(["exec", ...(input === undefined ? [] : ["-i"]), "-u", user, "-w", "/opt/hermes", agent, "sh", "-c", withContainerEnv, "sh", ...args], input);
}

function agentPython(code: string): string {
  return inAgent([PY, "-"], code);
}

async function signUp(page: Page): Promise<void> {
  await page.goto("/sign-up");
  await page.getByLabel("Name").fill(who.name);
  await page.getByLabel("Email").fill(who.email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/\/verify/);
  await page.goto(firstUrl((await waitForMail(who.email, /confirm/i)).text));
}

test.beforeAll(async ({ browser }) => {
  const page = await (await browser.newContext({ ignoreHTTPSErrors: true })).newPage();
  await signUp(page);
  const info = (await (await page.request.get("/api/me/agent")).json()) as { url: string };
  const slug = new URL(info.url).hostname.split(".")[0] ?? "";
  const c = await waitFor("agent running", () => (agentContainer(slug)?.state === "running" ? agentContainer(slug) : null), 240_000);
  agent = c.name;
  // Healthy means the gateway is up, so the Vixi Cloud init step (dev CA trust, config) has run.
  await waitFor("agent healthy", () => docker(["inspect", "-f", "{{.State.Health.Status}}", agent]).trim() === "healthy", 240_000);
  user = docker(["exec", agent, "sh", "-c", 'stat -c %u:%g "$HERMES_HOME"']).trim();
});

test("Telegram QR setup: upstream's client pairs through Vixi and receives the bot token once", async ({ request }) => {
  const created = JSON.parse(
    agentPython(`
import json, dataclasses
from hermes_cli import telegram_managed_bot as t
p = t.create_pairing(bot_name="Hermes Agent")
print(json.dumps({"api": t._api_url(), "pairing": p and dataclasses.asdict(p)}))
`),
  ) as { api: string; pairing: { pairing_id: string; suggested_username: string; deep_link: string } | null };
  expect(created.api).toBe("https://app.localhost:8443");
  const pairing = created.pairing;
  if (!pairing) throw new Error("the agent's client got no pairing");
  expect(pairing.deep_link).toBe(`https://t.me/newbot/vixi_dev_manager_bot/${pairing.suggested_username}?name=Vixi`);

  const pollOnce = (p: unknown) =>
    JSON.parse(
      agentPython(`
import json, dataclasses
from hermes_cli import telegram_managed_bot as t
r = t.poll_pairing_result_once(None, t.TelegramPairing(**json.loads(${JSON.stringify(JSON.stringify(p))})))
print(json.dumps(r and dataclasses.asdict(r)))
`),
    ) as { token: string; bot_username: string; owner_user_id: number } | null;

  expect(pollOnce(pairing)).toBeNull(); // waiting: nobody has created the bot yet

  // The person opens the deep link and creates the bot: Telegram delivers managed_bot to the webhook via the edge.
  const mock = await request.post(`${MOCK}/control/create-bot`, { data: { username: pairing.suggested_username, ownerId: 31337 } });
  const made = (await mock.json()) as { webhookStatus: number; bot: { username: string; token: string } };
  expect(made.webhookStatus).toBe(200);

  const ready = pollOnce(pairing);
  expect(ready).toEqual({ token: made.bot.token, bot_username: pairing.suggested_username, owner_user_id: 31337 });
  expect(pollOnce(pairing)).toBeNull(); // handed over once: the next poll is 410 claimed

  // Vixi keeps no token: the row is claimed, its Telegram ids cleared, and the token appears in no column.
  const row = sql(`select status, bot_user_id is null, owner_telegram_id is null from telegram_pairing where id = '${pairing.pairing_id}'`);
  expect(row).toBe("claimed|t|t");
  expect(sql(`select count(*) from telegram_pairing where row_to_json(telegram_pairing)::text like '%${made.bot.token.split(":")[1]}%'`)).toBe("0");

  // A forged webhook (wrong secret) is refused.
  const forged = await request.post("/api/telegram/webhook", { headers: { "X-Telegram-Bot-Api-Secret-Token": "nope" }, data: {} });
  expect(forged.status()).toBe(401);
});

test("Diagnostics: `vixi debug share --vixi` in the agent uploads its bundle privately to Vixi", async ({ request }) => {
  const out = inAgent([PY, "-m", "hermes_cli.main", "debug", "share", "--vixi", "--yes", "--lines", "50"]);
  expect(out).toContain("Debug bundle sent to Vixi (private)");
  expect(out).toContain("viewable only by Vixi staff");
  expect(out).not.toMatch(/Nous/);
  const id = /Report ID {2}([0-9a-f-]{36})/.exec(out)?.[1];
  expect(id).toBeTruthy();

  const row = sql(`select d.status, d.source, d.size_bytes > 0, u.email, d.object_key from diagnostic_report d join "user" u on u.id = d.user_id where d.id = '${id}'`);
  const [status, source, sized, email, key] = row.split("|");
  expect([status, source, sized, email]).toEqual(["uploaded", "agent", "t", who.email]);
  // The object is in the private bucket, gzip, and holds the redacted bundle.
  if (!key) throw new Error("no object key");
  const listing = docker(["exec", "vixi-dev-s3-1", "awslocal", "s3", "ls", `s3://vixi-diagnostics/${key}`]);
  expect(listing).toContain(key.split("/").pop() ?? key);
  const bundle = JSON.parse(
    docker(["exec", "vixi-dev-s3-1", "sh", "-c", `awslocal s3 cp s3://vixi-diagnostics/${key} - | gunzip`]),
  ) as { format: string; redacted: boolean; files: Record<string, string> };
  expect(bundle.format).toBe("hermes-debug-share/1");
  expect(bundle.redacted).toBe(true);
  expect(Object.keys(bundle.files).length).toBeGreaterThan(0);

  // Without credentials nothing is accepted.
  expect((await request.post("/api/diagnostics/upload-url", { data: { contentType: "application/gzip", sizeBytes: 10 } })).status()).toBe(401);
});

test("Usage stats: upstream's sender posts to /v1/telemetry, which keeps daily totals only", async () => {
  const metric = `hermes.e2e.ops_${run}`;
  const post = (packageId: string) =>
    agentPython(`
import json
from hermes_cli.observability import shared_metrics_sender as s
pkg = {"schema_version": "hermes.shared_metrics.v4", "package_id": "${packageId}",
       "install_id": "4f1b7c2e-9a0d-4e8b-8c3f-2d6a5b4c3e21",
       "period_start": "2026-12-05T00:00:00+00:00", "period_end": "2026-12-06T00:00:00+00:00",
       "generated_at": "2026-12-06T00:05:00+00:00",
       "resource": {"architecture": "x86_64", "hermes_version": "0.23.6", "install_method": "docker", "os_family": "linux"},
       "metrics": [{"name": "${metric}", "type": "counter", "dimensions": {"surface": "cli"}, "value": 4}] * 40}
r = s._post("https://app.localhost:8443/v1/telemetry", json.dumps(pkg).encode(), timeout=10)
print(json.dumps({"status": r.status, "body": r.body}))
`);
  const first = JSON.parse(post(crypto.randomUUID())) as { status: number; body: string };
  expect(first.status).toBe(202);
  const id = crypto.randomUUID();
  expect(JSON.parse(post(id)).status).toBe(202);
  const again = JSON.parse(post(id)) as { status: number; body: string };
  expect(again.status).toBe(202);
  expect(JSON.parse(again.body)).toMatchObject({ duplicate: true });

  // Two distinct packages of 40 x 4: one aggregate row, no install id or package content kept.
  expect(sql(`select total, packages from telemetry_daily where metric = '${metric}' and day = '2026-12-06'`)).toBe("320|2");
  expect(sql(`select count(*) from telemetry_daily where dimensions::text like '%4f1b7c2e%'`)).toBe("0");
  // The agent's shipped default is Vixi's ingest.
  expect(agentPython("from hermes_cli.observability.shared_metrics_send_config import DEFAULT_ENDPOINT as e; print(e)").trim()).toBe(
    "https://app.tavix.dev/v1/telemetry",
  );
});
