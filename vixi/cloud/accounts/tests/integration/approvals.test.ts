import { generateKeyPairSync } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GET as getApproval } from "@/app/api/approvals/[id]/route";
import { POST as resolve } from "@/app/api/approvals/[id]/resolve/route";
import { GET as listApprovals } from "@/app/api/approvals/route";
import { POST as settle } from "@/app/api/internal/approvals/[id]/settle/route";
import { GET as decisions } from "@/app/api/internal/approvals/decisions/route";
import { POST as createApproval } from "@/app/api/internal/approvals/route";
import { GET as getAgent } from "@/app/api/me/agent/route";
import { GET as getPrefs, PUT as putPrefs } from "@/app/api/me/notification-prefs/route";
import { POST as register } from "@/app/api/push/register/route";
import { getDb } from "@/db";
import { approvalActionToken, approvalRequest, auditEvent, instance } from "@/db/schema/app";
import { randomToken, sha256Hex } from "@/lib/crypto";
import { setPushSenderForTests, type PushPayload } from "@/lib/push";
import { ApnsSender, FcmSender, PlatformPushSender, type Http2Request } from "@/lib/push-transports";
import { BASE, installFakes, pkce, resetDb, signUpVerified, type Browser, type Harness } from "./helpers";

/**
 * Phone approvals end to end against a real database, with the real APNs and FCM senders talking to
 * fakes of Apple's and Google's endpoints: an agent asks, each phone gets an actionable push with its
 * own single-use token, a notification action answers, the agent's long poll hands the answer over
 * once, and the agent settles it.
 */

let h: Harness;
beforeEach(async () => {
  await resetDb();
  h = installFakes();
});
afterEach(() => setPushSenderForTests(undefined));

const IOS_TOKEN = "a".repeat(64);
const ANDROID_TOKEN = "fcm-device-token-1";

interface Captured {
  ios: { headers: Record<string, string>; body: Record<string, unknown> }[];
  android: Record<string, unknown>[];
}

function iosAt(c: Captured, i: number): Captured["ios"][number] {
  const push = c.ios.at(i);
  if (!push) throw new Error(`no APNs push #${i}`);
  return push;
}

/** The real senders, pointed at fake APNs (HTTP/2) and FCM (OAuth + messages:send) endpoints. */
function mockPlatforms(): Captured {
  const captured: Captured = { ios: [], android: [] };
  const ec = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const apns: Http2Request = async (_origin, headers, body) => {
    captured.ios.push({ headers, body: JSON.parse(body) as Record<string, unknown> });
    return { status: 200, body: "" };
  };
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).includes("oauth2")) return Response.json({ access_token: "ya29.fake", expires_in: 3600 });
    captured.android.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return Response.json({ name: "projects/p/messages/1" });
  }) as typeof fetch;
  setPushSenderForTests(
    new PlatformPushSender(
      {
        ios: new ApnsSender({ keyId: "KEY123", teamId: "TEAM123", privateKey: ec, bundleId: "dev.tavix.vixi", production: false }, apns),
        android: new FcmSender({ project_id: "p", client_email: "svc@p.iam.gserviceaccount.com", private_key: rsa }, fetchImpl),
      },
      { async send() {} },
    ),
  );
  return captured;
}

/** A signed-in phone: an OAuth access token from the `vixi-mobile` client (as the app gets it). */
async function phoneSignIn(browser: Browser): Promise<string> {
  const { verifier, challenge } = pkce();
  const redirect = "vixi://auth/callback";
  const q = new URLSearchParams({
    response_type: "code",
    client_id: "vixi-mobile",
    redirect_uri: redirect,
    scope: "openid profile email offline_access",
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "s",
  });
  const auth = await browser.fetch(`/api/auth/oauth2/authorize?${q}`);
  let back = new URL(auth.headers.get("location") ?? "", BASE);
  if (back.pathname === "/consent") {
    const res = await browser.fetch("/api/auth/oauth2/consent", { json: { accept: true, oauth_query: back.search.slice(1) } });
    back = new URL(((await res.json()) as { url: string }).url);
  }
  const tok = await browser.fetch("/api/auth/oauth2/token", {
    method: "POST",
    form: { grant_type: "authorization_code", code: back.searchParams.get("code") ?? "", redirect_uri: redirect, client_id: "vixi-mobile", code_verifier: verifier },
  });
  return ((await tok.json()) as { access_token: string }).access_token;
}

function call(path: string, init: { method?: string; auth?: string; json?: unknown; headers?: Record<string, string> } = {}): Request {
  return new Request(new URL(path, BASE), {
    method: init.method ?? (init.json === undefined ? "GET" : "POST"),
    headers: {
      ...(init.auth ? { authorization: init.auth } : {}),
      ...(init.json === undefined ? {} : { "content-type": "application/json" }),
      ...init.headers,
    },
    body: init.json === undefined ? undefined : JSON.stringify(init.json),
  });
}

const params = (id: string) => ({ params: Promise.resolve({ id }) });
const read = async <T>(res: Response) => (await res.json()) as T;

async function setup(email: string) {
  const { browser, userId } = await signUpVerified(h, email);
  await getAgent(browser.request("/api/me/agent"));
  const instanceToken = randomToken("vxi_");
  await getDb().update(instance).set({ instanceTokenHash: sha256Hex(instanceToken) }).where(eq(instance.userId, userId));
  await register(browser.request("/api/push/register", { json: { platform: "ios", token: IOS_TOKEN, deviceName: "iPhone" } }));
  await register(browser.request("/api/push/register", { json: { platform: "android", token: ANDROID_TOKEN, deviceName: "Pixel" } }));
  const phone = await phoneSignIn(browser);
  return { browser, userId, agent: `Bearer ${instanceToken}`, phone: `Bearer ${phone}` };
}

const ask = (auth: string, json: unknown, headers?: Record<string, string>) =>
  createApproval(call("/api/internal/approvals", { auth, json, headers }));

describe("phone approvals", () => {
  it("runs approve-from-the-lock-screen end to end with per-device single-use tokens", async () => {
    const captured = mockPlatforms();
    const { agent, phone, userId } = await setup("flow@example.com");

    const created = await ask(agent, { requestId: "req-1", kind: "approval", title: "Vixi needs your approval", body: "rm -rf build/", ttlSeconds: 300 });
    expect(created.status).toBe(201);
    const approval = await read<{ id: string; devices: number; delivered: number }>(created);
    expect(approval).toMatchObject({ devices: 2, delivered: 2 });

    // iOS: actionable alert, the category the app registered, a token beside aps.
    expect(captured.ios).toHaveLength(1);
    const ios = iosAt(captured, 0);
    expect(ios.headers).toMatchObject({ "apns-push-type": "alert", "apns-collapse-id": `approval-${approval.id}`, "apns-topic": "dev.tavix.vixi" });
    expect(ios.body.aps).toMatchObject({ category: "VIXI_APPROVAL", badge: 1, "interruption-level": "time-sensitive" });
    expect(ios.body).toMatchObject({ vixi: "approval", approvalId: approval.id, kind: "approval", risk: "normal" });
    // Android: data-only, so the app's messaging service draws the buttons.
    const android = (captured.android[0] as { message: { notification?: unknown; data: Record<string, string> } }).message;
    expect(android.notification).toBeUndefined();
    expect(android.data).toMatchObject({ actionCategory: "VIXI_APPROVAL", approvalId: approval.id });
    const iosToken = String(ios.body.actionToken);
    expect(iosToken).not.toBe(android.data.actionToken);
    // Only hashes are stored.
    const stored = await getDb().select().from(approvalActionToken).where(eq(approvalActionToken.approvalId, approval.id));
    expect(stored.map((t) => t.tokenHash)).toContain(sha256Hex(iosToken));
    expect(JSON.stringify(stored)).not.toContain(iosToken);

    // A retry of the same request does not notify again.
    expect((await ask(agent, { requestId: "req-1", kind: "approval", title: "t", body: "rm -rf build/" })).status).toBe(200);
    expect(captured.ios).toHaveLength(1);

    // The app's list and badge count.
    const list = await read<{ needsYou: number; approvals: { id: string }[] }>(await listApprovals(call("/api/approvals", { auth: phone })));
    expect(list.needsYou).toBe(1);
    expect(JSON.stringify(list)).not.toContain("actionToken");

    // The lock-screen Approve: no bearer, just the token.
    const approved = await resolve(call(`/api/approvals/${approval.id}/resolve`, { json: { decision: "approve", actionToken: iosToken } }), params(approval.id));
    expect(approved.status).toBe(200);
    expect(await read(approved)).toMatchObject({ status: "approved" });

    // Both tokens are dead now: the used one, and the other phone's.
    for (const token of [iosToken, android.data.actionToken]) {
      const again = await resolve(call(`/api/approvals/${approval.id}/resolve`, { json: { decision: "deny", actionToken: token } }), params(approval.id));
      expect(again.status).toBe(401);
    }
    // The other phones withdraw the notification and the badge drops.
    const closed = iosAt(captured, -1);
    expect(closed.headers["apns-push-type"]).toBe("background");
    expect(closed.body).toEqual({ aps: { "content-available": 1, badge: 0 }, vixi: "approval_closed", approvalId: approval.id });

    // The agent's long poll gets the decision once, as upstream's `once`.
    const polled = await read<{ decisions: unknown[] }>(await decisions(call("/api/internal/approvals/decisions?wait=1", { auth: agent })));
    expect(polled.decisions).toEqual([{ id: approval.id, requestId: "req-1", kind: "approval", choice: "once", text: null }]);
    const second = await read<{ decisions: unknown[] }>(await decisions(call("/api/internal/approvals/decisions", { auth: agent })));
    expect(second.decisions).toEqual([]);

    expect((await settle(call(`/api/internal/approvals/${approval.id}/settle`, { auth: agent, json: { outcome: "applied" } }), params(approval.id))).status).toBe(200);
    const [row] = await getDb().select().from(approvalRequest).where(eq(approvalRequest.id, approval.id));
    expect(row).toMatchObject({ status: "approved", choice: "once", decidedVia: "notification", outcome: "applied" });
    const actions = (await getDb().select().from(auditEvent).where(eq(auditEvent.userId, userId))).map((e) => e.action);
    expect(actions).toEqual(expect.arrayContaining(["approval.requested", "approval.resolved", "approval.settled"]));
  });

  it("wakes a waiting long poll as soon as the phone answers", async () => {
    mockPlatforms();
    const { agent, phone } = await setup("poll@example.com");
    const { id } = await read<{ id: string }>(await ask(agent, { requestId: "r", kind: "approval", title: "t", body: "ls" }));
    const started = Date.now();
    const waiting = decisions(call("/api/internal/approvals/decisions?wait=10", { auth: agent }));
    await new Promise((r) => setTimeout(r, 150));
    await resolve(call(`/api/approvals/${id}/resolve`, { auth: phone, json: { decision: "deny" } }), params(id));
    const got = await read<{ decisions: { choice: string }[] }>(await waiting);
    expect(got.decisions.map((d) => d.choice)).toEqual(["deny"]);
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it("keeps high-risk and cut commands for the app: hold, then biometrics", async () => {
    const captured = mockPlatforms();
    const { agent, phone } = await setup("risk@example.com");
    const { id } = await read<{ id: string }>(await ask(agent, { requestId: "h", kind: "approval", title: "t", body: "sudo rm -rf /", risk: "high" }));
    expect((iosAt(captured, 0).body.aps as Record<string, unknown>).category).toBe("VIXI_APPROVAL_REVIEW");
    const token = String(iosAt(captured, 0).body.actionToken);

    const fromLock = await resolve(call(`/api/approvals/${id}/resolve`, { json: { decision: "approve", actionToken: token } }), params(id));
    expect(fromLock.status).toBe(403);
    expect(await read(fromLock)).toMatchObject({ error: "open_app" });
    const unconfirmed = await resolve(call(`/api/approvals/${id}/resolve`, { auth: phone, json: { decision: "approve" } }), params(id));
    expect(await read(unconfirmed)).toMatchObject({ error: "confirmation_required" });
    const ok = await resolve(call(`/api/approvals/${id}/resolve`, { auth: phone, json: { decision: "approve", confirmed: true } }), params(id));
    expect(await read(ok)).toMatchObject({ status: "approved" });
    // First answer wins.
    const late = await resolve(call(`/api/approvals/${id}/resolve`, { auth: phone, json: { decision: "deny" } }), params(id));
    expect(late.status).toBe(409);
  });

  it("answers a question with Reply from the notification", async () => {
    const captured = mockPlatforms();
    const { agent } = await setup("q@example.com");
    const { id } = await read<{ id: string }>(await ask(agent, { requestId: "q", kind: "question", title: "Vixi has a question", body: "Which branch?", choices: ["main", "dev"] }));
    expect((iosAt(captured, 0).body.aps as Record<string, unknown>).category).toBe("VIXI_QUESTION");
    const res = await resolve(call(`/api/approvals/${id}/resolve`, { json: { decision: "reply", text: "dev", actionToken: String(iosAt(captured, 0).body.actionToken) } }), params(id));
    expect(await read(res)).toMatchObject({ status: "answered" });
    const got = await read<{ decisions: unknown[] }>(await decisions(call("/api/internal/approvals/decisions", { auth: agent })));
    expect(got.decisions).toEqual([{ id, requestId: "q", kind: "question", choice: "reply", text: "dev" }]);
  });

  it("closes a request answered on the agent itself, and expires old ones", async () => {
    const captured = mockPlatforms();
    const { agent, phone } = await setup("settle@example.com");
    const { id } = await read<{ id: string }>(await ask(agent, { requestId: "s", kind: "approval", title: "t", body: "ls" }));
    const res = await settle(call(`/api/internal/approvals/${id}/settle`, { auth: agent, json: { outcome: "resolved_elsewhere" } }), params(id));
    expect(await read(res)).toMatchObject({ status: "settled" });
    expect(iosAt(captured, -1).body).toMatchObject({ vixi: "approval_closed", approvalId: id });
    const late = await resolve(call(`/api/approvals/${id}/resolve`, { auth: phone, json: { decision: "approve" } }), params(id));
    expect(late.status).toBe(409);

    const old = await read<{ id: string }>(await ask(agent, { requestId: "old", kind: "approval", title: "t", body: "ls" }));
    await getDb().update(approvalRequest).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(approvalRequest.id, old.id));
    const expired = await resolve(call(`/api/approvals/${old.id}/resolve`, { auth: phone, json: { decision: "approve" } }), params(old.id));
    expect(expired.status).toBe(410);
    expect(await read(await getApproval(call(`/api/approvals/${old.id}`, { auth: phone }), params(old.id)))).toMatchObject({ status: "expired" });
  });

  it("keeps users and agents apart", async () => {
    mockPlatforms();
    const a = await setup("a@example.com");
    const b = await setup("b@example.com");
    const { id } = await read<{ id: string }>(await ask(a.agent, { requestId: "x", kind: "approval", title: "t", body: "ls" }));
    expect((await getApproval(call(`/api/approvals/${id}`, { auth: b.phone }), params(id))).status).toBe(404);
    expect((await resolve(call(`/api/approvals/${id}/resolve`, { auth: b.phone, json: { decision: "approve" } }), params(id))).status).toBe(404);
    expect((await settle(call(`/api/internal/approvals/${id}/settle`, { auth: b.agent, json: { outcome: "applied" } }), params(id))).status).toBe(404);
    // A phone token cannot read decisions without naming itself as a desktop agent, and then only its own.
    expect((await decisions(call("/api/internal/approvals/decisions", { auth: a.phone }))).status).toBe(400);
    await resolve(call(`/api/approvals/${id}/resolve`, { auth: a.phone, json: { decision: "approve" } }), params(id));
    const other = await decisions(call("/api/internal/approvals/decisions", { auth: a.phone, headers: { "x-vixi-agent-id": "desktop-abcdef12" } }));
    expect(await read(other)).toEqual({ decisions: [] });
    expect((await ask("Bearer vxi_nope", { requestId: "y", kind: "approval", title: "t", body: "ls" })).status).toBe(401);
    expect((await ask(a.agent, { requestId: "z", kind: "approval", title: "t", body: "ls", url: "https://evil.test/" })).status).toBe(400);
  });

  it("lets a desktop agent signed in as the user ask, labelled with its name", async () => {
    const captured = mockPlatforms();
    const { phone } = await setup("desk@example.com");
    const headers = { "x-vixi-agent-id": "desk-0123456789", "x-vixi-agent-name": "Mia's MacBook" };
    const res = await ask(phone, { requestId: "d1", kind: "approval", title: "Vixi needs your approval", body: "git push --force" }, headers);
    expect(res.status).toBe(201);
    const { id } = await read<{ id: string; agent: { kind: string; label: string } }>(res);
    expect(iosAt(captured, 0).body.aps).toMatchObject({ alert: { body: "Mia's MacBook: git push --force" } });
    await resolve(call(`/api/approvals/${id}/resolve`, { json: { decision: "deny", actionToken: String(iosAt(captured, 0).body.actionToken) } }), params(id));
    const got = await read<{ decisions: { choice: string }[] }>(await decisions(call("/api/internal/approvals/decisions", { auth: phone, headers })));
    expect(got.decisions.map((d) => d.choice)).toEqual(["deny"]);
  });

  it("stores quiet hours and makes ordinary notifications silent inside them, never approvals", async () => {
    const sent: PushPayload[] = [];
    setPushSenderForTests({ async send(_d, p) { sent.push(p); } });
    const { agent, phone } = await setup("quiet@example.com");
    // A window that always contains now: from the current UTC minute for 23h59m.
    const now = new Date();
    const start = `${String(now.getUTCHours()).padStart(2, "0")}:${String(now.getUTCMinutes()).padStart(2, "0")}`;
    const endMin = (now.getUTCHours() * 60 + now.getUTCMinutes() + 1439) % 1440;
    const end = `${String(Math.floor(endMin / 60)).padStart(2, "0")}:${String(endMin % 60).padStart(2, "0")}`;
    const put = await putPrefs(call("/api/me/notification-prefs", { method: "PUT", auth: phone, json: { quietHours: { enabled: true, start, end, timeZone: "UTC" } } }));
    expect(put.status).toBe(200);
    expect(await read(await getPrefs(call("/api/me/notification-prefs", { auth: phone })))).toMatchObject({ quietHours: { enabled: true, start, end, includeApprovals: false, timeZone: "UTC" } });
    const bad = await putPrefs(call("/api/me/notification-prefs", { method: "PUT", auth: phone, json: { quietHours: { enabled: true, start: "25:00", end, timeZone: "UTC" } } }));
    expect(bad.status).toBe(400);

    await ask(agent, { requestId: "qa", kind: "approval", title: "t", body: "ls" });
    expect(sent.at(-1)?.interruption).toBe("time-sensitive");
    const { POST: internalPush } = await import("@/app/api/internal/push/route");
    await internalPush(call("/api/internal/push", { auth: agent, json: { title: "Vixi finished", body: "Done." } }));
    expect(sent.at(-1)).toMatchObject({ title: "Vixi finished", interruption: "passive", badge: 1 });
  });
});
