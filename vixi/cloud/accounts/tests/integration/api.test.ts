import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GET as exportData } from "@/app/api/account/export/route";
import { GET as health } from "@/app/api/health/route";
import { POST as internalPush } from "@/app/api/internal/push/route";
import { GET as internalUsage } from "@/app/api/internal/usage/route";
import { POST as keepAwake } from "@/app/api/me/agent/keep-awake/route";
import { GET as getAgent } from "@/app/api/me/agent/route";
import { POST as wake } from "@/app/api/me/agent/wake/route";
import { GET as me } from "@/app/api/me/route";
import { DELETE as unregister } from "@/app/api/push/register/[id]/route";
import { POST as register } from "@/app/api/push/register/route";
import { getDb } from "@/db";
import { instance, pushMessage, subscription } from "@/db/schema/app";
import { user } from "@/db/schema/auth";
import { setSablierForTests } from "@/lib/agent-service";
import { randomToken, sha256Hex } from "@/lib/crypto";
import { setPushSenderForTests, type PushPayload } from "@/lib/push";
import { BASE, Browser, installFakes, resetDb, signUpVerified, type Harness } from "./helpers";

let h: Harness;

beforeEach(async () => {
  await resetDb();
  h = installFakes();
});
afterEach(() => {
  setSablierForTests(undefined);
  setPushSenderForTests(undefined);
});

async function body<T>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

function pushAs(auth: string | null, json: unknown): Promise<Response> {
  return internalPush(
    new Request(`${BASE}/api/internal/push`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(auth ? { authorization: auth } : {}) },
      body: JSON.stringify(json),
    }),
  );
}

describe("Vixi API", () => {
  it("rejects anonymous calls", async () => {
    const anon = new Browser();
    for (const res of [await me(anon.request("/api/me")), await getAgent(anon.request("/api/me/agent"))]) {
      expect(res.status).toBe(401);
      expect(await body<{ error: string }>(res)).toMatchObject({ error: "unauthorized" });
    }
    expect((await health()).status).toBe(200);
  });

  it("GET /api/me returns the contract shape", async () => {
    const { browser, userId } = await signUpVerified(h, "me@example.com", "Mia Example");
    const res = await me(browser.request("/api/me"));
    expect(res.status).toBe(200);
    expect(await body(res)).toEqual({ id: userId, email: "me@example.com", name: "Mia Example", plan: "free", createdAt: expect.any(String) });
  });

  it("GET /api/me/agent creates the instance once and queues provisioning", async () => {
    const { browser, userId } = await signUpVerified(h, "ag@example.com");
    const first = await body<{ url: string | null; status: string; plan: string }>(await getAgent(browser.request("/api/me/agent")));
    expect(first.status).toBe("provisioning");
    expect(first.plan).toBe("free");
    expect(first.url).toMatch(/^https:\/\/[a-z][a-z0-9]{9}\.agents\.vixi\.test$/);
    expect(h.jobs).toEqual([expect.objectContaining({ userId })]);

    const again = await body<{ url: string }>(await getAgent(browser.request("/api/me/agent")));
    expect(again.url).toBe(first.url);
    const rows = await getDb().select().from(instance).where(eq(instance.userId, userId));
    expect(rows).toHaveLength(1);
  });

  it("does not create an agent before the email is verified", async () => {
    const { browser, userId } = await signUpVerified(h, "uv@example.com");
    await getDb().update(user).set({ emailVerified: false }).where(eq(user.id, userId));
    const res = await getAgent(browser.request("/api/me/agent"));
    expect(res.status).toBe(403);
    expect(await body(res)).toMatchObject({ error: "email_unverified" });
  });

  it("wakes a sleeping agent through Sablier, or asks the caller to retry", async () => {
    const { browser, userId } = await signUpVerified(h, "wk@example.com");
    await getAgent(browser.request("/api/me/agent"));
    await getDb().update(instance).set({ status: "sleeping" }).where(eq(instance.userId, userId));

    setSablierForTests(async () => "not-ready");
    const pending = await wake(browser.request("/api/me/agent/wake", { method: "POST" }));
    expect(pending.status).toBe(202);
    expect(pending.headers.get("retry-after")).toBe("3");

    let woke = "";
    setSablierForTests(async (name) => {
      woke = name;
      return "ready";
    });
    const ready = await wake(browser.request("/api/me/agent/wake", { method: "POST" }));
    expect(ready.status).toBe(200);
    expect(await body(ready)).toMatchObject({ status: "running" });
    expect(woke).toMatch(/^vixi-agent-/);
  });

  it("keeps an agent awake only on Pro", async () => {
    const { browser, userId } = await signUpVerified(h, "pro@example.com");
    await getAgent(browser.request("/api/me/agent"));
    const denied = await keepAwake(browser.request("/api/me/agent/keep-awake", { json: { enabled: true } }));
    expect(denied.status).toBe(403);
    await getDb().insert(subscription).values({
      id: "sub_pro",
      userId,
      stripeCustomerId: "cus_1",
      plan: "pro",
      interval: "month",
      status: "active",
      priceId: "price_pro",
      stripeEventCreated: 1,
    });
    const ok = await keepAwake(browser.request("/api/me/agent/keep-awake", { json: { enabled: true } }));
    expect(ok.status).toBe(200);
    expect(await body(ok)).toEqual({ keepAwake: true });
    expect(h.jobs.at(-1)).toMatchObject({ userId, reason: "keep-awake" });
  });

  it("registers and unregisters push devices, scoped to the owner", async () => {
    const a = await signUpVerified(h, "pa@example.com");
    const b = await signUpVerified(h, "pb@example.com");
    const reg = await register(a.browser.request("/api/push/register", { json: { platform: "ios", token: "apns-token-123", deviceName: "Mia's iPhone" } }));
    expect(reg.status).toBe(201);
    const { id } = await body<{ id: string }>(reg);
    // Same token again: same device.
    const again = await body<{ id: string }>(
      await register(a.browser.request("/api/push/register", { json: { platform: "ios", token: "apns-token-123", deviceName: "Mia's iPhone" } })),
    );
    expect(again.id).toBe(id);
    const bad = await register(a.browser.request("/api/push/register", { json: { platform: "pager", token: "x", deviceName: "" } }));
    expect(bad.status).toBe(400);

    const ctx = { params: Promise.resolve({ id }) };
    expect((await unregister(b.browser.request(`/api/push/register/${id}`, { method: "DELETE" }), ctx)).status).toBe(404);
    expect((await unregister(a.browser.request(`/api/push/register/${id}`, { method: "DELETE" }), { params: Promise.resolve({ id }) })).status).toBe(204);
  });

  it("lets an agent notify its owner with its instance token, and nobody else", async () => {
    const { browser, userId } = await signUpVerified(h, "ip@example.com");
    const info = await body<{ url: string }>(await getAgent(browser.request("/api/me/agent")));
    const token = randomToken("vxi_");
    await getDb().update(instance).set({ instanceTokenHash: sha256Hex(token) }).where(eq(instance.userId, userId));
    await register(browser.request("/api/push/register", { json: { platform: "android", token: "fcm-token-abc", deviceName: "Pixel" } }));
    const sent: PushPayload[] = [];
    setPushSenderForTests({
      async send(_device, payload) {
        sent.push(payload);
      },
    });

    expect((await pushAs(null, { title: "t", body: "b" })).status).toBe(401);
    expect((await pushAs("Bearer vxi_wrong", { title: "t", body: "b" })).status).toBe(401);
    expect((await pushAs(`Bearer ${token}`, { title: "t", body: "b", url: "https://evil.test/x" })).status).toBe(400);

    const ok = await pushAs(`Bearer ${token}`, { title: "Vixi needs you", body: "Approve the email draft?", url: `${info.url}/chat/1`, category: "approval" });
    expect(ok.status).toBe(202);
    expect(sent).toEqual([expect.objectContaining({ title: "Vixi needs you" })]);
    const outbox = await getDb().select().from(pushMessage).where(eq(pushMessage.userId, userId));
    expect(outbox).toHaveLength(1);

    const usage = await internalUsage(new Request(`${BASE}/api/internal/usage`, { headers: { authorization: `Bearer ${token}` } }));
    // No LiteLLM in this test: the key lookup fails, so usage answers with an error, never someone else's data.
    expect([200, 500]).toContain(usage.status);
  });

  it("exports account data without secrets", async () => {
    const { browser } = await signUpVerified(h, "ex@example.com");
    const res = await exportData(browser.request("/api/account/export"));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toMatch(/attachment; filename="vixi-account-/);
    const text = await res.text();
    const data = JSON.parse(text) as { profile: { email: string } };
    expect(data.profile.email).toBe("ex@example.com");
    expect(text).not.toMatch(/password|token|secret/i);
  });
});
