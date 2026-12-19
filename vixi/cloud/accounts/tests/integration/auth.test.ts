import { decodeJwt, decodeProtectedHeader } from "jose";
import { beforeEach, describe, expect, it } from "vitest";
import { POST as modelAccess } from "@/app/api/me/model-access/route";
import { POST as rotateModelAccess } from "@/app/api/me/model-access/rotate/route";
import { ensureInstanceRow } from "@/lib/instances";
import { AGENTS, BASE, Browser, firstUrl, installFakes, pkce, resetDb, signUpVerified, type Harness } from "./helpers";

let h: Harness;

beforeEach(async () => {
  await resetDb();
  h = installFakes();
});

function authorizeUrl(params: Record<string, string>): string {
  return `/api/auth/oauth2/authorize?${new URLSearchParams({ response_type: "code", state: "st-1", code_challenge_method: "S256", ...params })}`;
}

async function exchange(browser: Browser, form: Record<string, string>) {
  const res = await browser.fetch("/api/auth/oauth2/token", { method: "POST", form: { grant_type: "authorization_code", ...form } });
  const body = (await res.json()) as Record<string, string>;
  return { status: res.status, body };
}

/** Accept on the consent page (what the consent form posts), returning the client redirect. */
async function giveConsent(browser: Browser, consentUrl: URL): Promise<URL> {
  const consent = await browser.fetch("/api/auth/oauth2/consent", { json: { accept: true, oauth_query: consentUrl.search.slice(1) } });
  if (consent.status !== 200) throw new Error(`consent failed: ${consent.status}`);
  return new URL(((await consent.json()) as { url: string }).url);
}

async function desktopToken(browser: Browser, port: number, expectConsent = true, withResource = true) {
  const redirect = `http://127.0.0.1:${port}/callback`;
  const { verifier, challenge } = pkce();
  const resource: Record<string, string> = withResource ? { resource: `${new URL(BASE).origin}/api` } : {};
  const auth = await browser.fetch(
    authorizeUrl({ client_id: "vixi-desktop", redirect_uri: redirect, scope: "openid profile email offline_access", code_challenge: challenge, ...resource }),
  );
  expect(auth.status).toBe(302);
  const first = new URL(auth.headers.get("location") ?? "", BASE);
  // First time: the consent page, carrying the signed authorization request. Later: straight back.
  expect(first.pathname).toBe(expectConsent ? "/consent" : "/callback");
  const back = expectConsent ? await giveConsent(browser, first) : first;
  expect(back.origin + back.pathname).toBe(redirect);
  const code = back.searchParams.get("code") ?? "";
  const tok = await exchange(browser, { code, redirect_uri: redirect, client_id: "vixi-desktop", code_verifier: verifier, ...resource });
  expect(tok.status).toBe(200);
  return tok.body;
}

describe("email and password", () => {
  it("requires a verified email before sign-in, and verification signs the person in", async () => {
    const b = new Browser();
    const up = await b.fetch("/api/auth/sign-up/email", { json: { email: "ada@example.com", password: "correct horse battery", name: "Ada" } });
    expect(up.status).toBe(200);
    expect(b.cookieHeader()).not.toContain("session_token");

    const early = await b.fetch("/api/auth/sign-in/email", { json: { email: "ada@example.com", password: "correct horse battery" } });
    expect(early.status).toBe(403);

    const mail = await h.mailer.waitFor("ada@example.com", /confirm/i);
    const link = new URL(firstUrl(mail.text));
    expect(link.origin).toBe(new URL(BASE).origin);
    const verified = await b.fetch(link.pathname + link.search);
    expect(verified.status).toBe(302);
    expect(b.cookieHeader()).toContain("vixi.session_token");

    const session = await b.fetch("/api/auth/get-session");
    const s = (await session.json()) as { user: { email: string; emailVerified: boolean } };
    expect(s.user).toMatchObject({ email: "ada@example.com", emailVerified: true });
  });

  it("rejects short passwords and wrong passwords", async () => {
    const b = new Browser();
    const short = await b.fetch("/api/auth/sign-up/email", { json: { email: "x@example.com", password: "short", name: "X" } });
    expect(short.status).toBe(400);
    await signUpVerified(h, "bea@example.com");
    const wrong = await new Browser().fetch("/api/auth/sign-in/email", { json: { email: "bea@example.com", password: "not the password" } });
    expect(wrong.status).toBe(401);
    const right = await new Browser().fetch("/api/auth/sign-in/email", { json: { email: "bea@example.com", password: "correct horse battery" } });
    expect(right.status).toBe(200);
  });

  it("signs in with an emailed one-time code", async () => {
    await signUpVerified(h, "cy@example.com");
    const b = new Browser();
    const send = await b.fetch("/api/auth/email-otp/send-verification-otp", { json: { email: "cy@example.com", type: "sign-in" } });
    expect(send.status).toBe(200);
    const mail = await h.mailer.waitFor("cy@example.com", /code/i);
    const otp = /\b(\d{6})\b/.exec(mail.text)?.[1];
    expect(otp).toBeDefined();
    const bad = await b.fetch("/api/auth/sign-in/email-otp", { json: { email: "cy@example.com", otp: "000000" === otp ? "111111" : "000000" } });
    expect(bad.status).toBe(400);
    const ok = await b.fetch("/api/auth/sign-in/email-otp", { json: { email: "cy@example.com", otp } });
    expect(ok.status).toBe(200);
    expect(b.cookieHeader()).toContain("vixi.session_token");
  });

  it("resets a password with the emailed link", async () => {
    await signUpVerified(h, "di@example.com");
    const b = new Browser();
    await b.fetch("/api/auth/request-password-reset", { json: { email: "di@example.com", redirectTo: "/reset-password" } });
    const mail = await h.mailer.waitFor("di@example.com", /reset/i);
    const link = new URL(firstUrl(mail.text));
    const landing = await b.fetch(link.pathname + link.search);
    const token = new URL(landing.headers.get("location") ?? "", BASE).searchParams.get("token");
    expect(token).toBeTruthy();
    const reset = await b.fetch("/api/auth/reset-password", { json: { newPassword: "a brand new passphrase", token } });
    expect(reset.status).toBe(200);
    const signIn = await new Browser().fetch("/api/auth/sign-in/email", { json: { email: "di@example.com", password: "a brand new passphrase" } });
    expect(signIn.status).toBe(200);
  });
});

describe("OIDC issuer", () => {
  it("publishes discovery with PKCE", async () => {
    const res = await new Browser().fetch("/api/auth/.well-known/openid-configuration");
    expect(res.status).toBe(200);
    const d = (await res.json()) as Record<string, unknown>;
    expect(d.issuer).toBe(`${new URL(BASE).origin}/api/auth`);
    expect(d.code_challenge_methods_supported).toContain("S256");
  });

  it("signs a user into their agent (vixi-agent): wildcard redirect only for live slugs", async () => {
    const { browser, userId } = await signUpVerified(h, "eve@example.com");
    const { row } = await ensureInstanceRow(userId, "free");
    const redirect = `https://${row.slug}.${new URL(AGENTS).host}/auth/callback`;
    const { verifier, challenge } = pkce();

    const res = await browser.fetch(
      authorizeUrl({ client_id: "vixi-agent", redirect_uri: redirect, scope: "openid profile email offline_access", code_challenge: challenge }),
    );
    expect(res.status).toBe(302);
    const loc = new URL(res.headers.get("location") ?? "");
    expect(loc.origin + loc.pathname).toBe(redirect);
    const code = loc.searchParams.get("code");
    expect(code).toBeTruthy();
    expect(loc.searchParams.get("state")).toBe("st-1");

    const tok = await exchange(browser, { code: code ?? "", redirect_uri: redirect, client_id: "vixi-agent", code_verifier: verifier });
    expect(tok.status).toBe(200);
    const idToken = decodeJwt(tok.body.id_token ?? "");
    expect(idToken.sub).toBe(userId);
    expect(idToken.iss).toBe(`${new URL(BASE).origin}/api/auth`);
    expect(idToken.aud).toBe("vixi-agent");
    // Upstream's verifier accepts RS*/ES* only.
    expect(decodeProtectedHeader(tok.body.id_token ?? "").alg).toBe("ES256");
    expect(tok.body.refresh_token).toBeTruthy();

    // A slug that is not a live instance is refused, as is a look-alike host.
    for (const bad of [`https://nosuchslug0.${new URL(AGENTS).host}/auth/callback`, `https://${row.slug}.${new URL(AGENTS).host}.evil.test/auth/callback`]) {
      const r = await browser.fetch(authorizeUrl({ client_id: "vixi-agent", redirect_uri: bad, scope: "openid", code_challenge: challenge }));
      const where = r.headers.get("location") ?? "";
      expect(where.startsWith(bad)).toBe(false);
    }
  });

  it("refuses a code without the PKCE verifier", async () => {
    const { browser, userId } = await signUpVerified(h, "fay@example.com");
    const { row } = await ensureInstanceRow(userId, "free");
    const redirect = `https://${row.slug}.${new URL(AGENTS).host}/auth/callback`;
    const { challenge } = pkce();
    const res = await browser.fetch(authorizeUrl({ client_id: "vixi-agent", redirect_uri: redirect, scope: "openid", code_challenge: challenge }));
    const code = new URL(res.headers.get("location") ?? "").searchParams.get("code") ?? "";
    const tok = await exchange(browser, { code, redirect_uri: redirect, client_id: "vixi-agent", code_verifier: pkce().verifier });
    expect(tok.status).toBe(400);
  });
});

describe("desktop model access (vixi-desktop + /api/me/model-access)", () => {

  it("issues JWT access tokens for the Vixi API to a loopback redirect on any port", async () => {
    const { browser, userId } = await signUpVerified(h, "gus@example.com");
    const t1 = await desktopToken(browser, 53111);
    const claims = decodeJwt(t1.access_token ?? "");
    expect(claims.sub).toBe(userId);
    expect(claims.aud === `${new URL(BASE).origin}/api` || (Array.isArray(claims.aud) && claims.aud.includes(`${new URL(BASE).origin}/api`))).toBe(true);
    // Consent is remembered; a different loopback port still matches the registered redirect.
    await desktopToken(browser, 61234, false);
  });

  it("also accepts the desktop's opaque access token (no resource requested)", async () => {
    const { browser } = await signUpVerified(h, "op@example.com");
    const { access_token } = await desktopToken(browser, 50002, true, false);
    expect((access_token ?? "").split(".")).toHaveLength(1);
    const r = await modelAccess(new Request(`${BASE}/api/me/model-access`, { method: "POST", headers: { authorization: `Bearer ${access_token}` } }));
    expect(r.status).toBe(200);
  });

  it("refuses non-loopback http and unregistered paths for the desktop client", async () => {
    const { browser } = await signUpVerified(h, "hal@example.com");
    const { challenge } = pkce();
    for (const bad of ["http://evil.test:5000/callback", "http://127.0.0.1:5000/other"]) {
      const r = await browser.fetch(authorizeUrl({ client_id: "vixi-desktop", redirect_uri: bad, scope: "openid", code_challenge: challenge }));
      expect((r.headers.get("location") ?? "").startsWith(bad)).toBe(false);
    }
  });

  it("returns the user's model key, idempotently, and rotates it", async () => {
    const { browser, userId } = await signUpVerified(h, "ivy@example.com");
    const { access_token } = await desktopToken(browser, 50001);
    const call = (handler: (r: Request) => Promise<Response>) =>
      handler(new Request(`${BASE}/api/me/model-access`, { method: "POST", headers: { authorization: `Bearer ${access_token}` } }));

    const r1 = await call(modelAccess);
    expect(r1.status).toBe(200);
    const a1 = (await r1.json()) as {
      baseUrl: string;
      apiKey: string;
      models: { id: string; label: string; tier: string }[];
      plan: string;
      allowance: { dailyUsd: number };
    };
    expect(a1.baseUrl).toBe("https://models.vixi.test/v1");
    expect(a1.apiKey).toMatch(/^sk-fake-/);
    expect(a1.plan).toBe("free");
    expect(a1.models).toEqual([{ id: "claude-haiku-5-5", label: "Fast", tier: "fast" }]);
    expect(a1.allowance.dailyUsd).toBe(0.5);
    expect(h.keys.keys.get(a1.apiKey)).toMatchObject({ alias: `vixi-user-${userId}`, dailyUsd: 0.5, models: ["claude-haiku-5-5"] });

    const r2 = await call(modelAccess);
    expect(((await r2.json()) as { apiKey: string }).apiKey).toBe(a1.apiKey);
    expect(h.keys.calls.filter((c) => c.startsWith("generate"))).toHaveLength(1);

    const rot = await call(rotateModelAccess);
    expect(rot.status).toBe(200);
    const a3 = (await rot.json()) as { apiKey: string };
    expect(a3.apiKey).not.toBe(a1.apiKey);
    expect(await h.keys.exists(a1.apiKey)).toBe(false);
    const r4 = await call(modelAccess);
    expect(((await r4.json()) as { apiKey: string }).apiKey).toBe(a3.apiKey);
  });

  it("refuses session cookies, bad tokens and agent-audience tokens", async () => {
    const { browser, userId } = await signUpVerified(h, "jo@example.com");
    const viaCookie = await modelAccess(browser.request("/api/me/model-access", { method: "POST" }));
    expect(viaCookie.status).toBe(401);
    expect(((await viaCookie.json()) as { error: string }).error).toBe("bearer_required");

    const garbage = await modelAccess(new Request(`${BASE}/api/me/model-access`, { method: "POST", headers: { authorization: "Bearer nope" } }));
    expect(garbage.status).toBe(401);

    // An agent's token (no Vixi API audience) must not unlock the key.
    const { row } = await ensureInstanceRow(userId, "free");
    const redirect = `https://${row.slug}.${new URL(AGENTS).host}/auth/callback`;
    const { verifier, challenge } = pkce();
    const res = await browser.fetch(authorizeUrl({ client_id: "vixi-agent", redirect_uri: redirect, scope: "openid", code_challenge: challenge }));
    const code = new URL(res.headers.get("location") ?? "").searchParams.get("code") ?? "";
    const tok = await exchange(browser, { code, redirect_uri: redirect, client_id: "vixi-agent", code_verifier: verifier });
    for (const t of [tok.body.access_token, tok.body.id_token]) {
      const r = await modelAccess(new Request(`${BASE}/api/me/model-access`, { method: "POST", headers: { authorization: `Bearer ${t}` } }));
      expect(r.status).toBe(401);
    }
  });
});
