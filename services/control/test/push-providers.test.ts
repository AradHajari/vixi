// Push tokens from the Capacitor app: raw APNs (hex) and FCM tokens next to Expo, and the senders that deliver to them.
import { generateKeyPairSync, createVerify } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pushTokens } from "../src/db/schema";
import { sendPush, setApnsTransport, type ApnsRequest } from "../src/services/push";
import { json, makeApp, signup, type TestApp } from "./helpers";

const APNS_HEX = "a1b2c3d4".repeat(8);
const FCM_TOKEN = "fcm1:" + "A1b2C3-_".repeat(20);
const EXPO = "ExponentPushToken[abcdefghijklmnop]";

const ec = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
const P8 = ec.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const SA = JSON.stringify({ project_id: "vixi-test", client_email: "push@vixi-test.iam.gserviceaccount.com", private_key: rsa.privateKey.export({ type: "pkcs8", format: "pem" }).toString() });

const fcmCalls: Array<{ url: string; auth: string; body: { message: { token: string; notification: { title: string }; data: Record<string, string> } } }> = [];
let oauthCalls = 0;
let fcmStatus = 200;
const fakeFetch = async (url: string, init: RequestInit) => {
  if (url === "https://oauth2.googleapis.com/token") { oauthCalls++; return json(200, { access_token: "ya29.test", expires_in: 3600 }); }
  if (url.startsWith("https://fcm.googleapis.com/")) {
    fcmCalls.push({ url, auth: String((init.headers as Record<string, string>).authorization), body: JSON.parse(String(init.body)) });
    return fcmStatus === 200 ? json(200, { name: "projects/x/messages/1" }) : json(fcmStatus, { error: { status: "NOT_FOUND", details: [{ errorCode: "UNREGISTERED" }] } });
  }
  throw new Error(`unexpected ${url}`);
};

describe("push token registration", () => {
  let t: TestApp;
  beforeAll(async () => { t = await makeApp({ fetch: fakeFetch }); });
  afterAll(async () => { await t?.close(); });

  it("accepts APNs, FCM and Expo tokens for the caller's device, validates shape per provider and replaces on re-register", async () => {
    const u = await signup(t);
    const url = `/v1/devices/${u.auth.device.id}/push-token`;
    const post = (payload: object) => t.app.inject({ method: "POST", url, headers: u.headers, payload });
    expect((await post({ token: APNS_HEX, provider: "apns" })).statusCode).toBe(204);
    expect((await t.ctx.db.select().from(pushTokens).where(eq(pushTokens.userId, u.auth.user.id)))[0]).toMatchObject({ provider: "apns", token: APNS_HEX });
    expect((await post({ token: FCM_TOKEN, provider: "fcm" })).statusCode).toBe(204);
    expect((await t.ctx.db.select().from(pushTokens).where(eq(pushTokens.userId, u.auth.user.id)))[0]).toMatchObject({ provider: "fcm", token: FCM_TOKEN });
    expect((await post({ token: EXPO })).statusCode).toBe(204); // provider defaults to expo
    expect((await t.ctx.db.select().from(pushTokens).where(eq(pushTokens.userId, u.auth.user.id)))[0]).toMatchObject({ provider: "expo" });
    // wrong shape for the stated provider
    expect((await post({ token: "nothex", provider: "apns" })).statusCode).toBe(400);
    expect((await post({ token: APNS_HEX, provider: "fcm" })).statusCode).toBe(400);
    expect((await post({ token: FCM_TOKEN, provider: "expo" })).statusCode).toBe(400);
    expect((await post({ token: APNS_HEX, provider: "sms" })).statusCode).toBe(400);
    // another user's device is not yours
    const other = await signup(t);
    expect((await t.app.inject({ method: "POST", url, headers: other.headers, payload: { token: APNS_HEX, provider: "apns" } })).statusCode).toBe(404);
  });
});

describe("push delivery to APNs and FCM", () => {
  const apns: ApnsRequest[] = [];
  let apnsResult: { status: number; reason?: string } = { status: 200 };
  afterAll(() => setApnsTransport(null));

  async function setup(env: Record<string, string>) {
    const t = await makeApp({ env, fetch: fakeFetch });
    const u = await signup(t);
    return { t, u, url: `/v1/devices/${u.auth.device.id}/push-token`, msg: { userId: u.auth.user.id, title: "Approve payment", body: "Pay $20", url: "/app/work/approvals?id=1", kind: "approval", data: { approvalId: "a1", n: 3 } } };
  }

  it("with no credentials configured it logs and skips, never throws", async () => {
    const { t, u, url, msg } = await setup({});
    try {
      await t.app.inject({ method: "POST", url, headers: u.headers, payload: { token: APNS_HEX, provider: "apns" } });
      expect(await sendPush(t.ctx, msg)).toBe(0);
      await t.app.inject({ method: "POST", url, headers: u.headers, payload: { token: FCM_TOKEN, provider: "fcm" } });
      expect(await sendPush(t.ctx, msg)).toBe(0);
      expect(fcmCalls).toHaveLength(0);
      expect(await t.ctx.db.select().from(pushTokens).where(eq(pushTokens.userId, u.auth.user.id))).toHaveLength(1); // token kept
    } finally { await t.close(); }
  });

  it("APNs: sends a signed ES256 token-auth request with the alert payload; a dead token is dropped", async () => {
    setApnsTransport(async (r) => { apns.push(r); return apnsResult; });
    const { t, u, url, msg } = await setup({ APNS_KEY_P8: P8, APNS_KEY_ID: "KEY1234567", APNS_TEAM_ID: "TESTTEAMID", APNS_TOPIC: "dev.tavix.app" });
    try {
      await t.app.inject({ method: "POST", url, headers: u.headers, payload: { token: APNS_HEX, provider: "apns" } });
      expect(await sendPush(t.ctx, msg)).toBe(1);
      const r = apns.at(-1)!;
      expect(r).toMatchObject({ host: "api.push.apple.com", token: APNS_HEX, topic: "dev.tavix.app", priority: "10" });
      const [h, p, sig] = r.jwt.split(".") as [string, string, string];
      expect(JSON.parse(Buffer.from(h, "base64url").toString())).toEqual({ alg: "ES256", kid: "KEY1234567" });
      expect(JSON.parse(Buffer.from(p, "base64url").toString()).iss).toBe("TESTTEAMID");
      expect(createVerify("sha256").update(`${h}.${p}`).verify({ key: ec.publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(sig, "base64url"))).toBe(true);
      expect(JSON.parse(r.payload)).toMatchObject({ aps: { alert: { title: "Approve payment", body: "Pay $20" } }, url: "/app/work/approvals?id=1", kind: "approval", approvalId: "a1" });
      apnsResult = { status: 400, reason: "BadDeviceToken" };
      expect(await sendPush(t.ctx, msg)).toBe(0);
      expect(await t.ctx.db.select().from(pushTokens).where(eq(pushTokens.userId, u.auth.user.id))).toHaveLength(0);
    } finally { await t.close(); }
  });

  it("APNs: a bad key is logged and skipped", async () => {
    const { t, u, url, msg } = await setup({ APNS_KEY_P8: "not a key", APNS_KEY_ID: "K", APNS_TEAM_ID: "T" });
    try {
      await t.app.inject({ method: "POST", url, headers: u.headers, payload: { token: APNS_HEX, provider: "apns" } });
      expect(await sendPush(t.ctx, msg)).toBe(0);
    } finally { await t.close(); }
  });

  it("FCM: gets an OAuth token from the service account (cached), sends HTTP v1 with string data; UNREGISTERED drops the token", async () => {
    const { t, u, url, msg } = await setup({ FCM_SERVICE_ACCOUNT_JSON: SA });
    try {
      await t.app.inject({ method: "POST", url, headers: u.headers, payload: { token: FCM_TOKEN, provider: "fcm" } });
      const o0 = oauthCalls;
      expect(await sendPush(t.ctx, msg)).toBe(1);
      expect(await sendPush(t.ctx, msg)).toBe(1);
      expect(oauthCalls - o0).toBeLessThanOrEqual(1);
      const c = fcmCalls.at(-1)!;
      expect(c.url).toBe("https://fcm.googleapis.com/v1/projects/vixi-test/messages:send");
      expect(c.auth).toBe("Bearer ya29.test");
      expect(c.body.message).toMatchObject({ token: FCM_TOKEN, notification: { title: "Approve payment" }, data: { url: "/app/work/approvals?id=1", kind: "approval", approvalId: "a1", n: "3" } });
      fcmStatus = 404;
      expect(await sendPush(t.ctx, msg)).toBe(0);
      expect(await t.ctx.db.select().from(pushTokens).where(eq(pushTokens.userId, u.auth.user.id))).toHaveLength(0);
    } finally { fcmStatus = 200; await t.close(); }
  });

  it("an unparsable FCM service account is skipped without throwing", async () => {
    const { t, u, url, msg } = await setup({ FCM_SERVICE_ACCOUNT_JSON: "{oops" });
    try {
      await t.app.inject({ method: "POST", url, headers: u.headers, payload: { token: FCM_TOKEN, provider: "fcm" } });
      expect(await sendPush(t.ctx, msg)).toBe(0);
    } finally { await t.close(); }
  });
});
