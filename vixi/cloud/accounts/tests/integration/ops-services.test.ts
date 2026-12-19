import { gunzipSync, gzipSync } from "node:zlib";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PUT as uploadPut } from "@/app/api/diagnostics/uploads/[id]/route";
import { POST as uploadUrl } from "@/app/api/diagnostics/upload-url/route";
import { GET as getAgent } from "@/app/api/me/agent/route";
import { POST as webhook } from "@/app/api/telegram/webhook/route";
import { GET as pollRoute } from "@/app/v1/telegram/pairings/[id]/route";
import { POST as createRoute } from "@/app/v1/telegram/pairings/route";
import { POST as telemetryRoute } from "@/app/v1/telemetry/route";
import { getDb } from "@/db";
import { auditEvent, diagnosticReport, instance, telegramPairing, telemetryDaily } from "@/db/schema/app";
import { randomToken, sha256Hex } from "@/lib/crypto";
import { sweepDiagnostics } from "@/lib/diagnostics";
import { MemoryObjectStore, setObjectStoreForTests } from "@/lib/object-store";
import { resetRateLimits } from "@/lib/rate-limit";
import { setTelegramForTests, sweepTelegramPairings, webhookSecret, type ManagerBot } from "@/lib/telegram-pairing";
import { BASE, installFakes, resetDb, signUpVerified, type Browser, type Harness } from "./helpers";

/** A pairing request from one client address (behind Traefik, the last X-Forwarded-For entry). */
function pairFrom(address: string): Promise<Response> {
  return createRoute(new Request(`${BASE}/v1/telegram/pairings`, { method: "POST", headers: { "x-forwarded-for": address }, body: "{}" }));
}

let h: Harness;
let store: MemoryObjectStore;

beforeEach(async () => {
  await resetDb();
  h = installFakes();
  store = new MemoryObjectStore();
  setObjectStoreForTests(store);
  resetRateLimits();
  process.env.TELEGRAM_MANAGER_BOT_TOKEN = "111:manager-token";
  process.env.TELEGRAM_API_URL = "https://telegram.test";
});
afterEach(() => {
  setObjectStoreForTests(undefined);
  setTelegramForTests(undefined);
  delete process.env.TELEGRAM_MANAGER_BOT_TOKEN;
  delete process.env.TELEGRAM_API_URL;
});

async function body<T>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

const BOT_TOKEN = "7000000001:AAHtestTokenForTheNewManagedBot_0123456789";
const bot: ManagerBot = { token: "111:manager-token", apiUrl: "https://telegram.test" };

function fakeTelegram(calls: { method: string; params: Record<string, unknown> }[], failToken = false) {
  setTelegramForTests(async <T>(_bot: ManagerBot, method: string, params: Record<string, unknown>) => {
    calls.push({ method, params });
    if (method === "getMe") return { username: "VixiSetupBot" } as T;
    if (method === "getManagedBotToken") {
      if (failToken) throw new Error("Telegram getManagedBotToken failed: 500");
      return BOT_TOKEN as T;
    }
    return true as T;
  });
}

function hook(update: unknown, secret = webhookSecret(bot)): Promise<Response> {
  return webhook(
    new Request(`${BASE}/api/telegram/webhook`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": secret },
      body: JSON.stringify(update),
    }),
  );
}

function poll(id: string, token: string | null): Promise<Response> {
  return pollRoute(
    new Request(`${BASE}/v1/telegram/pairings/${id}`, { headers: token ? { authorization: `Bearer ${token}` } : {} }),
    { params: Promise.resolve({ id }) },
  );
}

interface Pairing {
  pairing_id: string;
  poll_token: string;
  suggested_username: string;
  deep_link: string;
  qr_payload: string;
  expires_at: string;
}

async function startPairing(name = "My Vixi"): Promise<Pairing> {
  const res = await createRoute(
    new Request(`${BASE}/v1/telegram/pairings`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ bot_name: name }) }),
  );
  expect(res.status).toBe(201);
  return body<Pairing>(res);
}

describe("Telegram pairing service", () => {
  it("creates a pairing, matches Telegram's managed_bot update and hands the token over once", async () => {
    const calls: { method: string; params: Record<string, unknown> }[] = [];
    fakeTelegram(calls);
    const p = await startPairing();
    expect(p.suggested_username).toMatch(/^vixi_[a-z0-9]{16}_bot$/);
    expect(p.deep_link).toBe(`https://t.me/newbot/VixiSetupBot/${p.suggested_username}?name=My+Vixi`);
    expect(p.qr_payload).toBe(p.deep_link);

    expect(await body(await poll(p.pairing_id, p.poll_token))).toMatchObject({ status: "waiting" });
    expect((await poll(p.pairing_id, "vtp_wrong")).status).toBe(401);
    expect((await poll(p.pairing_id, null)).status).toBe(401);
    expect((await poll("aaaaaaaaaaaaaaaa", p.poll_token)).status).toBe(404);

    // Wrong secret: refused, nothing changes.
    const update = { update_id: 1, managed_bot: { user: { id: 424242 }, bot: { id: 7000000001, is_bot: true, username: p.suggested_username.toUpperCase() } } };
    expect((await hook(update, "nope")).status).toBe(401);
    expect(await body(await poll(p.pairing_id, p.poll_token))).toMatchObject({ status: "waiting" });

    expect((await hook(update)).status).toBe(200);
    const ready = await body<Record<string, unknown>>(await poll(p.pairing_id, p.poll_token));
    expect(ready).toEqual({ status: "ready", token: BOT_TOKEN, bot_username: p.suggested_username.toUpperCase(), owner_user_id: 424242 });
    expect(calls.find((c) => c.method === "getManagedBotToken")?.params).toEqual({ user_id: 7000000001 });

    // Once: a second poll is told it was claimed, and nothing about the bot's token or owner is stored.
    const again = await poll(p.pairing_id, p.poll_token);
    expect(again.status).toBe(410);
    expect(await body(again)).toMatchObject({ error: "claimed" });
    const [row] = await getDb().select().from(telegramPairing).where(eq(telegramPairing.id, p.pairing_id));
    expect(row).toMatchObject({ status: "claimed", ownerTelegramId: null, botUserId: null });
    expect(JSON.stringify(row)).not.toContain(BOT_TOKEN);
  });

  it("releases the claim when Telegram fails, so the next poll retries", async () => {
    const calls: { method: string; params: Record<string, unknown> }[] = [];
    fakeTelegram(calls, true);
    const p = await startPairing();
    await hook({ managed_bot: { user: { id: 5 }, bot: { id: 7000000001, username: p.suggested_username } } });
    const failed = await poll(p.pairing_id, p.poll_token);
    expect(failed.status).toBe(502);
    expect(await body(failed)).toMatchObject({ error: "telegram_token_fetch_failed" });
    fakeTelegram(calls);
    expect(await body(await poll(p.pairing_id, p.poll_token))).toMatchObject({ status: "ready", token: BOT_TOKEN });
  });

  it("ignores bots it did not ask for, expires pairings and sweeps them", async () => {
    fakeTelegram([]);
    // Upstream clients' default bot name becomes Vixi's.
    expect((await startPairing("Hermes Agent")).deep_link).toMatch(/\?name=Vixi$/);
    const p = await startPairing();
    expect((await hook({ managed_bot: { user: { id: 5 }, bot: { id: 9, username: "someone_else_bot" } } })).status).toBe(200);
    expect(await body(await poll(p.pairing_id, p.poll_token))).toMatchObject({ status: "waiting" });
    await getDb().update(telegramPairing).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(telegramPairing.id, p.pairing_id));
    const gone = await poll(p.pairing_id, p.poll_token);
    expect(gone.status).toBe(410);
    expect(await body(gone)).toMatchObject({ error: "expired" });
    expect(await sweepTelegramPairings(getDb(), new Date(Date.now() + 2 * 86_400_000))).toBe(2);
  });

  it("answers 503 with upstream's error code when no manager bot is configured", async () => {
    delete process.env.TELEGRAM_MANAGER_BOT_TOKEN;
    const res = await createRoute(new Request(`${BASE}/v1/telegram/pairings`, { method: "POST", body: "{}" }));
    expect(res.status).toBe(503);
    expect(await body(res)).toMatchObject({ error: "telegram_manager_bot_token_not_configured" });
  });

  it("rate-limits pairing creation per address", async () => {
    fakeTelegram([]);
    for (let i = 0; i < 10; i++) expect((await pairFrom("203.0.113.9")).status).toBe(201);
    const limited = await pairFrom("203.0.113.9");
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBeTruthy();
  });
});

function bundle(): Uint8Array {
  const envelope = { format: "hermes-debug-share/1", redacted: true, created: new Date().toISOString(), files: { report: "hello" } };
  return new Uint8Array(gzipSync(Buffer.from(JSON.stringify(envelope))));
}

async function ticket(auth: { browser?: Browser; bearer?: string }, sizeBytes: number) {
  const init = { json: { contentType: "application/gzip", sizeBytes } };
  const req = auth.browser
    ? auth.browser.request("/api/diagnostics/upload-url", init)
    : new Request(`${BASE}/api/diagnostics/upload-url`, {
        method: "POST",
        headers: { "content-type": "application/json", ...(auth.bearer ? { authorization: `Bearer ${auth.bearer}` } : {}) },
        body: JSON.stringify(init.json),
      });
  return uploadUrl(req);
}

function put(url: string, bytes: Uint8Array, type = "application/gzip"): Promise<Response> {
  const u = new URL(url);
  const id = u.pathname.split("/").at(-1) ?? "";
  return uploadPut(new Request(u, { method: "PUT", headers: { "content-type": type }, body: bytes as Uint8Array<ArrayBuffer> }), {
    params: Promise.resolve({ id }),
  });
}

describe("Diagnostics upload", () => {
  it("lets a cloud agent upload a bundle with its instance token, once, into private storage", async () => {
    const { browser, userId } = await signUpVerified(h, "diag@example.com");
    await getAgent(browser.request("/api/me/agent"));
    const token = randomToken("vxi_");
    await getDb().update(instance).set({ instanceTokenHash: sha256Hex(token) }).where(eq(instance.userId, userId));
    const bytes = bundle();

    expect((await ticket({}, bytes.byteLength)).status).toBe(401);
    const res = await ticket({ bearer: token }, bytes.byteLength);
    expect(res.status).toBe(200);
    const t = await body<{ id: string; uploadUrl: string; viewUrl: string; expiresAt: string; retentionDays: number }>(res);
    expect(t.uploadUrl).toMatch(new RegExp(`^${BASE}/api/diagnostics/uploads/${t.id}\\?token=vdu_`));
    expect(t.viewUrl).toBe(`${BASE}/admin/diagnostics/${t.id}`);
    expect(t.retentionDays).toBe(30);
    expect(new Date(t.expiresAt).getTime() - Date.now()).toBeGreaterThan(29 * 86_400_000);

    expect((await put(t.uploadUrl.replace(/token=[^&]+/, "token=vdu_wrong"), bytes)).status).toBe(403);
    expect((await put(t.uploadUrl, bytes, "text/plain")).status).toBe(400);
    expect((await put(t.uploadUrl, bytes.slice(0, 5))).status).toBe(400);
    expect((await put(t.uploadUrl, bytes)).status).toBe(200);
    expect((await put(t.uploadUrl, bytes)).status).toBe(403);

    const [row] = await getDb().select().from(diagnosticReport).where(eq(diagnosticReport.id, t.id));
    expect(row).toMatchObject({ userId, source: "agent", status: "uploaded", uploadTokenHash: null });
    const stored = store.objects.get(row?.objectKey ?? "");
    expect(stored?.contentType).toBe("application/gzip");
    expect(JSON.parse(gunzipSync(Buffer.from(stored?.body ?? [])).toString())).toMatchObject({ files: { report: "hello" } });
    const audit = await getDb().select().from(auditEvent).where(eq(auditEvent.action, "diagnostics.uploaded"));
    expect(audit[0]?.data).toMatchObject({ reportId: t.id, source: "agent" });
  });

  it("accepts a signed-in person (session) and refuses wrong types and sizes", async () => {
    const { browser } = await signUpVerified(h, "app@example.com");
    expect((await uploadUrl(browser.request("/api/diagnostics/upload-url", { json: { contentType: "text/plain", sizeBytes: 10 } }))).status).toBe(400);
    expect((await ticket({ browser }, 64 * 1024 * 1024)).status).toBe(413);
    const bytes = bundle();
    const t = await body<{ uploadUrl: string }>(await ticket({ browser }, bytes.byteLength));
    expect((await put(t.uploadUrl, bytes)).status).toBe(200);
    expect((await getDb().select().from(diagnosticReport))[0]?.source).toBe("app");
  });

  it("answers 503 when storage is not configured", async () => {
    setObjectStoreForTests(null);
    const { browser } = await signUpVerified(h, "nostore@example.com");
    const res = await ticket({ browser }, 10);
    expect(res.status).toBe(503);
    expect(await body(res)).toMatchObject({ error: "diagnostics_unavailable" });
  });

  it("deletes bundles after 30 days and abandoned uploads after an hour", async () => {
    const { browser } = await signUpVerified(h, "sweep@example.com");
    const bytes = bundle();
    const done = await body<{ id: string; uploadUrl: string }>(await ticket({ browser }, bytes.byteLength));
    await put(done.uploadUrl, bytes);
    await ticket({ browser }, bytes.byteLength);
    expect(store.objects.size).toBe(1);
    expect(await sweepDiagnostics({ now: new Date(Date.now() + 2 * 3600_000) })).toBe(1);
    expect(await getDb().select().from(diagnosticReport)).toHaveLength(1);
    expect(await sweepDiagnostics({ now: new Date(Date.now() + 31 * 86_400_000) })).toBe(1);
    expect(await getDb().select().from(diagnosticReport)).toHaveLength(0);
    expect(store.objects.size).toBe(0);
  });
});

function pkg(overrides: Record<string, unknown> = {}) {
  return {
    schema_version: "hermes.shared_metrics.v4",
    package_id: randomUUID(),
    install_id: randomUUID(),
    period_start: "2026-12-05T00:00:00Z",
    period_end: "2026-12-06T00:00:00Z",
    generated_at: "2026-12-06T00:01:00Z",
    resource: { architecture: "arm64", hermes_version: "0.23.6", install_method: "git", os_family: "macos" },
    metrics: [
      { name: "hermes.session.count", type: "counter", dimensions: { platform: "cli", last_outcome: "success" }, value: 3 },
      { name: "hermes.session.count", type: "counter", dimensions: { last_outcome: "success", platform: "cli" }, value: 2 },
      { name: "hermes.model_tokens.sum", type: "counter", dimensions: { token_type: "input", model: "claude-sonnet-5-5" }, value: 1200 },
    ],
    ...overrides,
  };
}

function send(payload: unknown, gzip = false): Promise<Response> {
  const raw = Buffer.from(typeof payload === "string" ? payload : JSON.stringify(payload));
  const bodyBytes = gzip ? gzipSync(raw) : raw;
  return telemetryRoute(
    new Request(`${BASE}/v1/telemetry`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(gzip ? { "content-encoding": "gzip" } : {}) },
      body: new Uint8Array(bodyBytes),
    }),
  );
}

describe("Usage stats ingest", () => {
  it("stores daily aggregates only, once per package, with upstream's status codes", async () => {
    const p = pkg();
    expect((await send(p)).status).toBe(202);
    const dup = await send(p, true);
    expect(dup.status).toBe(202);
    expect(await body(dup)).toMatchObject({ duplicate: true });
    expect((await send(pkg(), true)).status).toBe(202);

    const rows = await getDb().select().from(telemetryDaily);
    const sessions = rows.find((r) => r.metric === "hermes.session.count");
    expect(sessions).toMatchObject({ day: "2026-12-06", total: 10, packages: 2, dimensions: { last_outcome: "success", platform: "cli" } });
    expect(rows.find((r) => r.metric === "vixi.package.resource")).toMatchObject({ total: 2, dimensions: { os_family: "macos" } });
    // Nothing identifying is kept: no install id anywhere.
    expect(JSON.stringify(rows)).not.toContain(p.install_id);

    expect((await send("not json")).status).toBe(400);
    expect((await send(pkg({ metrics: [] }))).status).toBe(400);
    expect((await send(pkg({ schema_version: "something.else" }))).status).toBe(400);
    const huge = pkg({ metrics: [{ name: "hermes.session.count", type: "counter", dimensions: { pad: "x".repeat(200) }, value: 1 }] });
    const big = JSON.stringify({ ...huge, resource: { ...huge.resource, pad: "y".repeat(60) }, filler: "z".repeat(1_100_000) });
    expect((await send(big)).status).toBe(413);
  });
});
