import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GET as aasa } from "@/app/.well-known/apple-app-site-association/route";
import { GET as assetlinks } from "@/app/.well-known/assetlinks.json/route";
import { POST as internalPush } from "@/app/api/internal/push/route";
import { GET as getAgent } from "@/app/api/me/agent/route";
import { GET as me } from "@/app/api/me/route";
import { POST as webSession } from "@/app/api/me/web-session/route";
import { GET as openPath } from "@/app/open/[...path]/route";
import { GET as openLink } from "@/app/open/route";
import { POST as register } from "@/app/api/push/register/route";
import { getDb } from "@/db";
import { instance, pushDevice, webSessionCode } from "@/db/schema/app";
import { user } from "@/db/schema/auth";
import { randomToken, sha256Hex } from "@/lib/crypto";
import { ensureInstanceRow } from "@/lib/instances";
import { setPushSenderForTests, type PushPayload } from "@/lib/push";
import { DeviceGoneError } from "@/lib/push-transports";
import { AGENTS, BASE, Browser, installFakes, pkce, resetDb, signUpVerified, type Harness } from "./helpers";

let h: Harness;
const MOBILE_REDIRECT = "vixi://auth/callback";
const SCOPE = "openid profile email offline_access";

beforeEach(async () => {
  await resetDb();
  h = installFakes();
});
afterEach(() => {
  setPushSenderForTests(undefined);
  delete process.env.APPLE_TEAM_ID;
  delete process.env.ANDROID_CERT_SHA256;
});

function authorizeUrl(params: Record<string, string>): string {
  return `/api/auth/oauth2/authorize?${new URLSearchParams({ response_type: "code", state: "st-m", code_challenge_method: "S256", ...params })}`;
}

async function token(browser: Browser, form: Record<string, string>) {
  const res = await browser.fetch("/api/auth/oauth2/token", { method: "POST", form: { client_id: "vixi-mobile", ...form } });
  return { status: res.status, body: (await res.json()) as Record<string, string> };
}

async function consent(browser: Browser, consentUrl: URL): Promise<URL> {
  const res = await browser.fetch("/api/auth/oauth2/consent", { json: { accept: true, oauth_query: consentUrl.search.slice(1) } });
  if (res.status !== 200) throw new Error(`consent failed: ${res.status}`);
  return new URL(((await res.json()) as { url: string }).url);
}

/** What the app does: authorize in the system browser (consent the first time), then exchange the code. */
async function mobileSignIn(browser: Browser, expectConsent = true) {
  const { verifier, challenge } = pkce();
  const auth = await browser.fetch(authorizeUrl({ client_id: "vixi-mobile", redirect_uri: MOBILE_REDIRECT, scope: SCOPE, code_challenge: challenge }));
  expect(auth.status).toBe(302);
  const first = new URL(auth.headers.get("location") ?? "", BASE);
  // First time: the consent page. Later: straight back to the app.
  expect(first.pathname).toBe(expectConsent ? "/consent" : "/callback");
  const back = expectConsent ? await consent(browser, first) : first;
  expect(`${back.protocol}//${back.host}${back.pathname}`).toBe(MOBILE_REDIRECT);
  expect(back.searchParams.get("state")).toBe("st-m");
  const tok = await token(browser, {
    grant_type: "authorization_code",
    code: back.searchParams.get("code") ?? "",
    redirect_uri: MOBILE_REDIRECT,
    code_verifier: verifier,
  });
  expect(tok.status).toBe(200);
  return tok.body;
}

function bearer(path: string, accessToken: string, init: { method?: string; json?: unknown } = {}): Request {
  return new Request(new URL(path, BASE), {
    method: init.method ?? (init.json === undefined ? "GET" : "POST"),
    headers: { authorization: `Bearer ${accessToken}`, ...(init.json === undefined ? {} : { "content-type": "application/json" }) },
    ...(init.json === undefined ? {} : { body: JSON.stringify(init.json) }),
  });
}

describe("mobile sign-in (vixi-mobile)", () => {
  it("signs in with PKCE to vixi://auth/callback, and its opaque access token calls the Vixi API", async () => {
    const { browser, userId } = await signUpVerified(h, "mo@example.com");
    const t = await mobileSignIn(browser);
    expect(t.refresh_token).toBeTruthy();
    expect((t.access_token ?? "").split(".")).toHaveLength(1);
    const res = await me(bearer("/api/me", t.access_token ?? ""));
    expect(res.status).toBe(200);
    expect(((await res.json()) as { id: string }).id).toBe(userId);
    // Consent is remembered.
    await mobileSignIn(browser, false);
  });

  it("refuses other redirects", async () => {
    const { browser } = await signUpVerified(h, "mr@example.com");
    const { challenge } = pkce();
    for (const bad of ["vixi://evil/callback", "vixi://auth/callback/x", "evil://auth/callback", "https://evil.test/callback", "http://127.0.0.1:5000/callback"]) {
      const r = await browser.fetch(authorizeUrl({ client_id: "vixi-mobile", redirect_uri: bad, scope: SCOPE, code_challenge: challenge }));
      expect((r.headers.get("location") ?? "").startsWith(bad)).toBe(false);
    }
  });

  it("sends prompt=create to the sign-up page", async () => {
    const { challenge } = pkce();
    const r = await new Browser().fetch(
      authorizeUrl({ client_id: "vixi-mobile", redirect_uri: MOBILE_REDIRECT, scope: SCOPE, code_challenge: challenge, prompt: "create" }),
    );
    expect(r.status).toBe(302);
    expect(new URL(r.headers.get("location") ?? "", BASE).pathname).toBe("/sign-up");
  });

  it("rotates refresh tokens: the old one stops working once used", async () => {
    const { browser } = await signUpVerified(h, "rt@example.com");
    const t = await mobileSignIn(browser);
    const r1 = await token(new Browser(), { grant_type: "refresh_token", refresh_token: t.refresh_token ?? "" });
    expect(r1.status).toBe(200);
    expect(r1.body.refresh_token).toBeTruthy();
    expect(r1.body.refresh_token).not.toBe(t.refresh_token);
    expect((await me(bearer("/api/me", r1.body.access_token ?? ""))).status).toBe(200);
    const replay = await token(new Browser(), { grant_type: "refresh_token", refresh_token: t.refresh_token ?? "" });
    expect(replay.status).toBeGreaterThanOrEqual(400);
  });

  it("revokes the refresh token on sign-out (the discovery revocation endpoint)", async () => {
    const { browser } = await signUpVerified(h, "so@example.com");
    const disco = (await (await new Browser().fetch("/api/auth/.well-known/openid-configuration")).json()) as { revocation_endpoint: string };
    expect(disco.revocation_endpoint).toBe(`${new URL(BASE).origin}/api/auth/oauth2/revoke`);
    const t = await mobileSignIn(browser);
    const rev = await new Browser().fetch("/api/auth/oauth2/revoke", {
      method: "POST",
      form: { token: t.refresh_token ?? "", token_type_hint: "refresh_token", client_id: "vixi-mobile" },
    });
    expect(rev.status).toBe(200);
    const after = await token(new Browser(), { grant_type: "refresh_token", refresh_token: t.refresh_token ?? "" });
    expect(after.status).toBeGreaterThanOrEqual(400);
  });

  it("does not accept opaque tokens from other clients (an agent's sign-in)", async () => {
    const { browser, userId } = await signUpVerified(h, "ag@example.com");
    const { row } = await ensureInstanceRow(userId, "free");
    const redirect = `https://${row.slug}.${new URL(AGENTS).host}/auth/callback`;
    const { verifier, challenge } = pkce();
    const res = await browser.fetch(authorizeUrl({ client_id: "vixi-agent", redirect_uri: redirect, scope: SCOPE, code_challenge: challenge }));
    const code = new URL(res.headers.get("location") ?? "").searchParams.get("code") ?? "";
    const tok = await browser.fetch("/api/auth/oauth2/token", {
      method: "POST",
      form: { grant_type: "authorization_code", code, redirect_uri: redirect, client_id: "vixi-agent", code_verifier: verifier },
    });
    const access = ((await tok.json()) as { access_token: string }).access_token;
    expect(access).toBeTruthy();
    expect((await me(bearer("/api/me", access))).status).toBe(401);
  });
});

async function setup(email: string) {
  const { browser, userId } = await signUpVerified(h, email);
  const t = await mobileSignIn(browser);
  const agent = (await (await getAgent(bearer("/api/me/agent", t.access_token ?? ""))).json()) as { url: string };
  return { userId, access: t.access_token ?? "", agentUrl: agent.url };
}
const ask = (access: string, next: unknown) => webSession(bearer("/api/me/web-session", access, { json: { next } }));

describe("POST /api/me/web-session", () => {
  it("gives a one-time link that signs the WebView in as the token's user and goes to next", async () => {
    const { userId, access, agentUrl } = await setup("ws@example.com");
    const next = `${agentUrl}/sessions/7?tab=chat`;
    const res = await ask(access, next);
    expect(res.status).toBe(200);
    const { url } = (await res.json()) as { url: string };
    const link = new URL(url);
    expect(link.origin).toBe(new URL(BASE).origin);
    expect(link.pathname).toBe("/api/auth/vixi/web-session");

    // Only a hash is stored, never the code.
    const code = link.searchParams.get("code") ?? "";
    const stored = await getDb().select().from(webSessionCode);
    expect(stored).toHaveLength(1);
    expect(stored[0]?.codeHash).not.toBe(code);
    expect(JSON.stringify(stored)).not.toContain(code);
    expect(stored[0]?.expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + 60_000);

    const webview = new Browser();
    const open = await webview.fetch(link.pathname + link.search);
    expect(open.status).toBe(302);
    expect(open.headers.get("location")).toBe(next);
    expect(webview.cookieHeader()).toContain("vixi.session_token");
    const session = (await (await webview.fetch("/api/auth/get-session")).json()) as { user: { id: string } };
    expect(session.user.id).toBe(userId);

    // The app host is allowed too.
    expect((await ask(access, `${BASE}/account`)).status).toBe(200);
  });

  it("is single-use: a replay creates no session", async () => {
    const { access } = await setup("rp@example.com");
    const { url } = (await (await ask(access, `${BASE}/`)).json()) as { url: string };
    const link = new URL(url);
    expect((await new Browser().fetch(link.pathname + link.search)).headers.get("location")).toBe(`${BASE}/`);
    const second = new Browser();
    const replay = await second.fetch(link.pathname + link.search);
    expect(replay.status).toBe(302);
    expect(new URL(replay.headers.get("location") ?? "", BASE).pathname).toBe("/sign-in");
    expect(second.cookieHeader()).not.toContain("session_token");
  });

  it("only one of two concurrent uses wins", async () => {
    const { access } = await setup("cc@example.com");
    const { url } = (await (await ask(access, `${BASE}/`)).json()) as { url: string };
    const link = new URL(url);
    const [a, b] = [new Browser(), new Browser()];
    await Promise.all([a.fetch(link.pathname + link.search), b.fetch(link.pathname + link.search)]);
    const signedIn = [a, b].filter((x) => x.cookieHeader().includes("session_token"));
    expect(signedIn).toHaveLength(1);
  });

  it("expires after 60 seconds", async () => {
    const { access } = await setup("ex@example.com");
    const { url } = (await (await ask(access, `${BASE}/`)).json()) as { url: string };
    await getDb().update(webSessionCode).set({ expiresAt: new Date(Date.now() - 1000) });
    const late = new Browser();
    const res = await late.fetch(new URL(url).pathname + new URL(url).search);
    expect(new URL(res.headers.get("location") ?? "", BASE).pathname).toBe("/sign-in");
    expect(late.cookieHeader()).not.toContain("session_token");
  });

  it("refuses unknown and malformed codes", async () => {
    for (const code of ["x", "a".repeat(43), "../../etc"]) {
      const b = new Browser();
      const res = await b.fetch(`/api/auth/vixi/web-session?code=${encodeURIComponent(code)}`);
      expect(res.status).toBe(302);
      expect(new URL(res.headers.get("location") ?? "", BASE).pathname).toBe("/sign-in");
      expect(b.cookieHeader()).not.toContain("session_token");
    }
  });

  it("validates next strictly: no other hosts, no other user's agent, https only", async () => {
    const { access, agentUrl } = await setup("nx@example.com");
    const other = await signUpVerified(h, "other@example.com");
    const { row } = await ensureInstanceRow(other.userId, "free");
    const agents = new URL(AGENTS);
    const host = new URL(agentUrl).host;
    const bad = [
      "https://evil.test/",
      `https://${row.slug}.${agents.host}/`,
      `http://${host}/`,
      `https://${host}.evil.test/`,
      `https://${host}:8443/`,
      `https://user:pw@${host}/`,
      `${BASE.replace("https://", "https://evil@")}/`,
      `https://${agents.host}/`,
      "/relative",
      "//evil.test/",
      "javascript:alert(1)",
      "data:text/html,hi",
      `https://${host}\\@evil.test/`,
      `https://app.vixi.test.evil.test/`,
      "",
      42,
    ];
    for (const next of bad) {
      const res = await ask(access, next);
      expect({ next, status: res.status }).toEqual({ next, status: 400 });
    }
    expect(await getDb().select().from(webSessionCode)).toHaveLength(0);
  });

  it("needs a bearer token, not a session cookie", async () => {
    const { browser } = await signUpVerified(h, "ck@example.com");
    const res = await webSession(browser.request("/api/me/web-session", { json: { next: `${BASE}/` } }));
    expect(res.status).toBe(401);
    expect(((await res.json()) as { error: string }).error).toBe("bearer_required");
    expect((await ask("garbage-token-garbage-token", `${BASE}/`)).status).toBe(401);
  });

  it("is refused once the account is no longer verified", async () => {
    const { userId, access } = await setup("gone@example.com");
    const { url } = (await (await ask(access, `${BASE}/`)).json()) as { url: string };
    await getDb().update(user).set({ emailVerified: false }).where(eq(user.id, userId));
    const b = new Browser();
    await b.fetch(new URL(url).pathname + new URL(url).search);
    expect(b.cookieHeader()).not.toContain("session_token");
  });
});

describe("push to phones", () => {
  it("passes url through to the sender and forgets devices the platform says are gone", async () => {
    const { browser, userId } = await signUpVerified(h, "ph@example.com");
    await getAgent(browser.request("/api/me/agent"));
    const tokenValue = randomToken("vxi_");
    await getDb().update(instance).set({ instanceTokenHash: sha256Hex(tokenValue) }).where(eq(instance.userId, userId));
    await register(browser.request("/api/push/register", { json: { platform: "ios", token: "a".repeat(64), deviceName: "iPhone" } }));
    await register(browser.request("/api/push/register", { json: { platform: "android", token: "fcm-gone", deviceName: "Pixel" } }));
    const sent: { platform: string; payload: PushPayload }[] = [];
    setPushSenderForTests({
      async send(device, payload) {
        if (device.token === "fcm-gone") throw new DeviceGoneError("gone");
        sent.push({ platform: device.platform, payload });
      },
    });
    const push = (json: unknown) =>
      internalPush(
        new Request(`${BASE}/api/internal/push`, {
          method: "POST",
          headers: { authorization: `Bearer ${tokenValue}`, "content-type": "application/json" },
          body: JSON.stringify(json),
        }),
      );
    for (const url of ["/sessions/42", "vixi://settings"]) {
      expect((await push({ title: "t", body: "b", url })).status).toBe(202);
    }
    expect((await push({ title: "t", body: "b", url: "https://evil.test/" })).status).toBe(400);
    expect((await push({ title: "t", body: "b", url: "//evil.test/" })).status).toBe(400);
    expect(sent.map((s) => s.payload.url)).toEqual(["/sessions/42", "vixi://settings"]);
    const devices = await getDb().select().from(pushDevice).where(eq(pushDevice.userId, userId));
    expect(devices.map((d) => d.platform)).toEqual(["ios"]);
  });
});

describe("Universal Links and App Links", () => {
  it("serves the association files when configured, and 404 otherwise", async () => {
    expect((await aasa()).status).toBe(404);
    expect((await assetlinks()).status).toBe(404);
    process.env.APPLE_TEAM_ID = "ABCDE12345";
    process.env.ANDROID_CERT_SHA256 = Array.from({ length: 32 }, () => "AB").join(":");
    const a = await aasa();
    expect(a.status).toBe(200);
    expect(a.headers.get("content-type")).toContain("application/json");
    expect(JSON.stringify(await a.json())).toContain("ABCDE12345.dev.tavix.vixi");
    const l = await assetlinks();
    expect(l.status).toBe(200);
    expect(JSON.stringify(await l.json())).toContain("dev.tavix.vixi");
  });

  it("sends /open/<path> to the signed-in user's agent, and others to sign in first", async () => {
    const anon = await openPath(new Request(`${BASE}/open/sessions/42?x=1`));
    expect(anon.status).toBe(302);
    const signIn = new URL(anon.headers.get("location") ?? "");
    expect(signIn.pathname).toBe("/sign-in");
    expect(signIn.searchParams.get("next")).toBe("/open/sessions/42?x=1");

    const { browser } = await signUpVerified(h, "op@example.com");
    const noAgent = await openPath(browser.request("/open/sessions/42"));
    expect(new URL(noAgent.headers.get("location") ?? "").pathname).toBe("/");
    const info = (await (await getAgent(browser.request("/api/me/agent"))).json()) as { url: string };
    const res = await openPath(browser.request("/open/sessions/42?x=1"));
    expect(res.headers.get("location")).toBe(`${info.url}/sessions/42?x=1`);
    const escape = await openPath(browser.request("/open//evil.test/x"));
    expect(new URL(escape.headers.get("location") ?? "").origin).toBe(new URL(BASE).origin);
  });

  it("follows /open?url= only for agent URLs", async () => {
    const good = `https://k3j9x2.${new URL(AGENTS).host}/sessions/1`;
    expect((await openLink(new Request(`${BASE}/open?url=${encodeURIComponent(good)}`))).headers.get("location")).toBe(good);
    for (const bad of ["https://evil.test/", "javascript:alert(1)", ""]) {
      const res = await openLink(new Request(`${BASE}/open?url=${encodeURIComponent(bad)}`));
      expect(new URL(res.headers.get("location") ?? "").origin).toBe(new URL(BASE).origin);
    }
  });
});
