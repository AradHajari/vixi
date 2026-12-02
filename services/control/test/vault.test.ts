// W3.5 vault: envelope encryption, credential request flow, audited instance reads, values never in logs.
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { vaultItems, vaultKeys } from "../src/db/schema";
import { open, seal } from "../src/lib/crypto";
import { Vault } from "../src/services/vault";
import { instanceToken, instHeaders, listen, makeApp, signup, type TestApp } from "./helpers";

const SECRET = "hunter2-SUPER-SECRET-VALUE-9f8e7d";
const SECRET2 = "sk-live-ANOTHER-SECRET-123abc";
let t: TestApp;
beforeAll(async () => { t = await makeApp({ env: { VAULT_BULK_SITE_LOGINS: "1" } }); }); // the hosted service's setting
afterAll(async () => { await t?.close(); });

describe("envelope encryption", () => {
  it("AES-GCM seal/open round-trips and rejects wrong AAD / tampering", () => {
    const k = Buffer.alloc(32, 1);
    const c = seal(k, Buffer.from("hello"), "aad");
    expect(open(k, c, "aad").toString()).toBe("hello");
    expect(() => open(k, c, "other")).toThrow();
    const b = Buffer.from(c, "base64"); b[b.length - 1]! ^= 1;
    expect(() => open(k, b.toString("base64"), "aad")).toThrow();
  });

  it("stores only ciphertext; per-user data keys are wrapped; another master key cannot decrypt", async () => {
    const s = await signup(t);
    const id = await t.ctx.vault.put(s.auth.user.id, { service: "uber", name: "me@x", values: { password: SECRET } });
    const [row] = await t.ctx.db.select().from(vaultItems).where(eq(vaultItems.id, id));
    expect(row!.ciphertext).not.toContain(SECRET);
    expect(Buffer.from(row!.ciphertext, "base64").toString("latin1")).not.toContain(SECRET);
    const [k] = await t.ctx.db.select().from(vaultKeys).where(eq(vaultKeys.userId, s.auth.user.id));
    expect(Buffer.from(k!.wrappedKey, "base64").length).toBe(12 + 16 + 32);
    expect((await t.ctx.vault.get(s.auth.user.id, id)).values).toEqual({ password: SECRET });
    const other = new Vault(t.ctx.db, Buffer.alloc(32, 9).toString("base64"));
    await expect(other.get(s.auth.user.id, id)).rejects.toThrow();
    // ciphertext moved to another user's row does not decrypt (AAD binds user + item)
    const s2 = await signup(t);
    const id2 = await t.ctx.vault.put(s2.auth.user.id, { service: "x", name: "y", values: { a: "b" } });
    await t.ctx.db.update(vaultItems).set({ ciphertext: row!.ciphertext }).where(eq(vaultItems.id, id2));
    await expect(t.ctx.vault.get(s2.auth.user.id, id2)).rejects.toThrow();
  });
});

describe("credential request flow", () => {
  it("instance requests → client fulfils → instance polls → fetches values (audited); values never in logs", async () => {
    const s = await signup(t);
    const tok = instanceToken(t, s.auth.user.id);
    const sub = await listen([`hermes:user:${s.auth.user.id}`]);
    try {
      const fields = [{ name: "username", label: "Email", secret: false }, { name: "password", label: "Password", secret: true }];
      const created = await t.app.inject({ method: "POST", url: "/internal/instance/credential-requests", headers: instHeaders(tok), payload: { service: "uber", fields, reason: "Book your ride", scope: "uber.com" } });
      expect(created.statusCode).toBe(200);
      const { id } = created.json();
      const ev = await sub.waitFor((m) => JSON.parse(m.message).kind === "credential_request");
      expect(JSON.parse(ev.message)).toMatchObject({ ch: "events", kind: "credential_request", body: { id, service: "uber", status: "pending" } });

      const pending = (await t.app.inject({ method: "GET", url: "/v1/credential-requests?status=pending", headers: s.headers })).json();
      expect(pending.map((r: { id: string }) => r.id)).toEqual([id]);
      // TST-CONN-007: the status filter is optional (and a bad one is a 400 naming "status")
      expect((await t.app.inject({ method: "GET", url: "/v1/credential-requests", headers: s.headers })).statusCode).toBe(200);
      expect((await t.app.inject({ method: "GET", url: "/v1/credential-requests?status=nope", headers: s.headers })).statusCode).toBe(400);
      expect((await t.app.inject({ method: "GET", url: `/internal/instance/credential-requests/${id}`, headers: instHeaders(tok) })).json()).toEqual({ status: "pending", kind: "secret" });

      const missing = await t.app.inject({ method: "POST", url: `/v1/credential-requests/${id}/fulfil`, headers: s.headers, payload: { values: { username: "me@x.com" } } });
      expect(missing.statusCode).toBe(400);
      const ful = await t.app.inject({ method: "POST", url: `/v1/credential-requests/${id}/fulfil`, headers: s.headers, payload: { values: { username: "me@x.com", password: SECRET } } });
      expect(ful.statusCode).toBe(200);
      const { secretRef } = ful.json();
      expect(ful.body).not.toContain(SECRET);
      expect((await t.app.inject({ method: "POST", url: `/v1/credential-requests/${id}/fulfil`, headers: s.headers, payload: { values: { username: "a", password: "b" } } })).statusCode).toBe(409);

      expect((await t.app.inject({ method: "GET", url: `/internal/instance/credential-requests/${id}`, headers: instHeaders(tok) })).json()).toEqual({ status: "fulfilled", kind: "secret", secretRef });
      const v = await t.app.inject({ method: "GET", url: `/internal/instance/vault/${secretRef}`, headers: instHeaders(tok) });
      expect(v.json().values).toEqual({ username: "me@x.com", password: SECRET });
      expect(v.headers["cache-control"]).toBe("no-store");

      const list = (await t.app.inject({ method: "GET", url: "/v1/vault", headers: s.headers })).json();
      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({ id: secretRef, service: "uber", name: "me@x.com" });
      expect(list[0].lastUsedAt).not.toBeNull();
      expect(JSON.stringify(list)).not.toContain(SECRET);

      const audit = (await t.app.inject({ method: "GET", url: "/v1/audit", headers: s.headers })).json();
      expect(audit.map((a: { action: string }) => a.action)).toEqual(expect.arrayContaining(["credential_request.create", "credential_request.fulfil", "vault.read"]));

      // A secret sent through every path: a failing request with the secret in the body also must not log it.
      await t.app.inject({ method: "POST", url: "/v1/auth/login", payload: { email: "nobody@example.com", password: SECRET2, device: { name: "x", platform: "ios", publicKey: "A".repeat(43) } } });
      await t.app.inject({ method: "POST", url: `/v1/credential-requests/${id}/fulfil`, headers: s.headers, payload: { values: { password: SECRET2 } } });
      await t.app.inject({ method: "POST", url: "/v1/auth/refresh", payload: { deviceId: s.auth.device.id, refreshToken: s.auth.refreshToken, ts: 0, sig: SECRET2 } });
      t.app.log.info({ values: { password: SECRET2 }, token: SECRET2, body: { password: SECRET2 } }, "accidental secret log attempt");
      const captured = t.logs.join("");
      expect(captured.length).toBeGreaterThan(1000); // we really captured trace-level logs
      for (const secret of [SECRET, SECRET2, tok, s.auth.refreshToken, s.auth.accessToken]) expect(captured).not.toContain(secret);
    } finally { sub.close(); }
  });

  it("a one-time code (kind code): masked field, read once by the instance, then gone", async () => {
    const s = await signup(t);
    const tok = instanceToken(t, s.auth.user.id);
    const CODE = "482916";
    // The instance sends no fields: control decides them.
    const { id } = (await t.app.inject({ method: "POST", url: "/internal/instance/credential-requests", headers: instHeaders(tok), payload: { service: "accounts.example.com", reason: "Enter the code accounts.example.com sent you", kind: "code" } })).json();
    const pending = (await t.app.inject({ method: "GET", url: "/v1/credential-requests?status=pending", headers: s.headers })).json();
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ id, kind: "secret", scope: "this one-time code", fields: [{ name: "code", label: "Verification code", secret: true }] });
    // A blank or over-long code is refused and the request stays pending.
    for (const code of ["   ", "1".repeat(33), "12\n34"]) expect((await t.app.inject({ method: "POST", url: `/v1/credential-requests/${id}/fulfil`, headers: s.headers, payload: { values: { code } } })).statusCode).toBeGreaterThanOrEqual(400);
    const ful = await t.app.inject({ method: "POST", url: `/v1/credential-requests/${id}/fulfil`, headers: s.headers, payload: { values: { code: `  ${CODE} ` } } });
    expect(ful.statusCode).toBe(200);
    const { secretRef } = ful.json();
    expect((await t.app.inject({ method: "GET", url: `/internal/instance/credential-requests/${id}`, headers: instHeaders(tok) })).json()).toEqual({ status: "fulfilled", kind: "secret", secretRef });
    const first = await t.app.inject({ method: "GET", url: `/internal/instance/vault/${secretRef}`, headers: instHeaders(tok) });
    expect(first.statusCode).toBe(200);
    expect(first.json().values).toEqual({ code: CODE });
    // Read once: the code is not kept anywhere the user's vault lists, and a second read finds nothing.
    expect((await t.app.inject({ method: "GET", url: `/internal/instance/vault/${secretRef}`, headers: instHeaders(tok) })).statusCode).toBe(404);
    expect((await t.app.inject({ method: "GET", url: "/v1/vault", headers: s.headers })).json()).toHaveLength(0);
    // An ordinary secret is still kept after a read.
    const keep = (await t.app.inject({ method: "POST", url: "/internal/instance/credential-requests", headers: instHeaders(tok), payload: { service: "duffel", fields: [{ name: "api_key", label: "Key", secret: true }], reason: "r", scope: "s" } })).json();
    const kept = (await t.app.inject({ method: "POST", url: `/v1/credential-requests/${keep.id}/fulfil`, headers: s.headers, payload: { values: { api_key: "k-123" } } })).json();
    await t.app.inject({ method: "GET", url: `/internal/instance/vault/${kept.secretRef}`, headers: instHeaders(tok) });
    expect((await t.app.inject({ method: "GET", url: `/internal/instance/vault/${kept.secretRef}`, headers: instHeaders(tok) })).statusCode).toBe(200);
  });

  it("decline, other users' instances cannot read, system items are hidden, delete works", async () => {
    const a = await signup(t);
    const b = await signup(t);
    const tokA = instanceToken(t, a.auth.user.id);
    const tokB = instanceToken(t, b.auth.user.id);
    const { id } = (await t.app.inject({ method: "POST", url: "/internal/instance/credential-requests", headers: instHeaders(tokA), payload: { service: "duffel", fields: [{ name: "api_key", label: "Key", secret: true }], reason: "r", scope: "s" } })).json();
    expect((await t.app.inject({ method: "POST", url: `/v1/credential-requests/${id}/decline`, headers: b.headers, payload: {} })).statusCode).toBe(404);
    expect((await t.app.inject({ method: "POST", url: `/v1/credential-requests/${id}/decline`, headers: a.headers, payload: {} })).statusCode).toBe(204);
    expect((await t.app.inject({ method: "GET", url: `/internal/instance/credential-requests/${id}`, headers: instHeaders(tokA) })).json()).toEqual({ status: "declined", kind: "secret" });

    const ref = await t.ctx.vault.put(a.auth.user.id, { service: "x", name: "n", values: { k: "v" } });
    expect((await t.app.inject({ method: "GET", url: `/internal/instance/vault/${ref}`, headers: instHeaders(tokB) })).statusCode).toBe(404);
    const sys = await t.ctx.vault.put(a.auth.user.id, { service: "litellm", name: "virtual-key", kind: "system", values: { key: "sk-sys" } });
    expect((await t.app.inject({ method: "GET", url: `/internal/instance/vault/${sys}`, headers: instHeaders(tokA) })).statusCode).toBe(404);
    expect((await t.app.inject({ method: "DELETE", url: `/v1/vault/${sys}`, headers: a.headers })).statusCode).toBe(404);
    expect((await t.app.inject({ method: "DELETE", url: `/v1/vault/${ref}`, headers: b.headers })).statusCode).toBe(404);
    expect((await t.app.inject({ method: "DELETE", url: `/v1/vault/${ref}`, headers: a.headers })).statusCode).toBe(204);
    expect((await t.app.inject({ method: "GET", url: `/internal/instance/vault/${ref}`, headers: instHeaders(tokA) })).statusCode).toBe(404);
    const denied = await t.ctx.db.execute<{ n: number }>(sql`select count(*)::int n from audit where action='vault.read_denied'`);
    expect(denied[0]!.n).toBeGreaterThanOrEqual(2);
  });

  it("expired requests cannot be fulfilled", async () => {
    const s = await signup(t);
    const tok = instanceToken(t, s.auth.user.id);
    const { id } = (await t.app.inject({ method: "POST", url: "/internal/instance/credential-requests", headers: instHeaders(tok), payload: { service: "x", fields: [{ name: "a", label: "A", secret: true }], reason: "r", scope: "s" } })).json();
    t.clock.advance(25 * 3600_000);
    const login = await t.app.inject({ method: "POST", url: "/v1/auth/login", payload: { email: s.email, password: "correct horse battery", device: { name: "p", platform: "ios", publicKey: s.key.publicKey } } });
    const h = { authorization: `Bearer ${login.json().accessToken}` };
    expect((await t.app.inject({ method: "GET", url: "/v1/credential-requests?status=expired", headers: h })).json().map((r: { id: string }) => r.id)).toContain(id);
    expect((await t.app.inject({ method: "POST", url: `/v1/credential-requests/${id}/fulfil`, headers: h, payload: { values: { a: "b" } } })).statusCode).toBe(409);
  });
});

describe("TST-hand4-w-002: the server decides which fields are secret", () => {
  it("password-like fields are forced secret, never become the item name or connection account", async () => {
    const s = await signup(t);
    const tok = instanceToken(t, s.auth.user.id);
    const fields = [{ name: "username", label: "Email", secret: false }, { name: "password", label: "Password", secret: false }, { name: "pin", label: "Code", secret: false }, { name: "notes", label: "Notes", secret: false }];
    const created = await t.app.inject({ method: "POST", url: "/internal/instance/credential-requests", headers: instHeaders(tok), payload: { service: "uber", fields, reason: "Book", scope: "uber.com" } });
    const { id } = created.json();
    const shown = (await t.app.inject({ method: "GET", url: "/v1/credential-requests?status=pending", headers: s.headers })).json()[0];
    expect(shown.fields.map((f: { name: string; secret: boolean }) => [f.name, f.secret])).toEqual([["username", false], ["password", true], ["pin", true], ["notes", true]]);
    const values = { username: "me@x.com", password: SECRET, pin: "1234", notes: "n" };
    expect((await t.app.inject({ method: "POST", url: `/v1/credential-requests/${id}/fulfil`, headers: s.headers, payload: { values } })).statusCode).toBe(200);
    const list = (await t.app.inject({ method: "GET", url: "/v1/vault", headers: s.headers })).json();
    expect(list[0].name).toBe("me@x.com");
    expect(JSON.stringify(list)).not.toContain(SECRET);
  });
});

describe("TST-hand4-w-001: items carry the site they were saved for", () => {
  it("origin is normalised on the request, kept on the vault item, and a different site can't read it", async () => {
    const s = await signup(t);
    const tok = instanceToken(t, s.auth.user.id);
    const body = { service: "Google", fields: [{ name: "password", label: "Password", secret: true }], reason: "Sign in", scope: "gmail" };
    expect((await t.app.inject({ method: "POST", url: "/internal/instance/credential-requests", headers: instHeaders(tok), payload: { ...body, origin: "javascript:alert(1)" } })).statusCode).toBe(400);
    const created = await t.app.inject({ method: "POST", url: "/internal/instance/credential-requests", headers: instHeaders(tok), payload: { ...body, origin: "accounts.google.com/signin?x=1" } });
    const { id } = created.json();
    expect((await t.app.inject({ method: "GET", url: "/v1/credential-requests?status=pending", headers: s.headers })).json()[0].origin).toBe("https://accounts.google.com");
    const { secretRef } = (await t.app.inject({ method: "POST", url: `/v1/credential-requests/${id}/fulfil`, headers: s.headers, payload: { values: { password: SECRET } } })).json();
    expect((await t.app.inject({ method: "GET", url: "/v1/vault", headers: s.headers })).json()[0].origin).toBe("https://accounts.google.com");
    const read = (origin?: string) => t.app.inject({ method: "GET", url: `/internal/instance/vault/${secretRef}${origin ? `?origin=${encodeURIComponent(origin)}` : ""}`, headers: instHeaders(tok) });
    expect((await read("https://accounts.google.com/x")).statusCode).toBe(200);
    expect((await read("https://mail.accounts.google.com")).statusCode).toBe(200);
    expect((await read("https://accounts.g00gle.com")).statusCode).toBe(403);
    expect((await read("https://evilaccounts.google.com.example.net")).statusCode).toBe(403);
    // Security audit 2026-11-11: a login saved for a site is never read without naming the page it is for (the instance
    // image reads saved logins through connection:site_logins and gets no secret_ref for one, so nothing relied on this).
    expect((await read()).statusCode).toBe(400);
    const denied = ((await t.app.inject({ method: "GET", url: "/v1/audit", headers: s.headers })).json() as Array<{ action: string }>).filter((a) => a.action === "vault.read_denied");
    expect(denied).toHaveLength(3);
  });
});

describe("BUG-PERM-6 / BUG-PERM-3: optional scope, site logins from the agent, cancel", () => {
  const siteReq = (origin: string) => ({ service: "ignored", reason: "Save your login", kind: "site_login", origin });
  const create = (tok: string, payload: object) => t.app.inject({ method: "POST", url: "/internal/instance/credential-requests", headers: instHeaders(tok), payload });

  it("an empty or missing scope is accepted; a connection scope from the instance is refused", async () => {
    const s = await signup(t);
    const tok = instanceToken(t, s.auth.user.id);
    const fields = [{ name: "api_key", label: "Key", secret: true }];
    expect((await create(tok, { service: "x", fields, reason: "r", scope: "" })).statusCode).toBe(200);
    expect((await create(tok, { service: "x", fields, reason: "r" })).statusCode).toBe(200);
    expect((await create(tok, { service: "x", fields, reason: "r", scope: "connection:telegram" })).statusCode).toBe(400);
    expect((await create(tok, { service: "x", reason: "r" })).statusCode).toBe(400); // a plain secret still names its fields
    expect((await create(tok, { service: "x", reason: "r", kind: "site_login" })).statusCode).toBe(400); // origin required
  });

  it("a site login joins Saved site logins for that site; the same username on two sites keeps both", async () => {
    const s = await signup(t);
    const tok = instanceToken(t, s.auth.user.id);
    const save = async (origin: string, username: string) => {
      const { id } = (await create(tok, siteReq(origin))).json();
      const shown = (await t.app.inject({ method: "GET", url: "/v1/credential-requests?status=pending", headers: s.headers })).json().find((r: { id: string }) => r.id === id);
      expect(shown).toMatchObject({ kind: "site_login", scope: "connection:site_logins" });
      expect(shown.fields.map((f: { name: string }) => f.name)).toEqual(["username", "password"]);
      expect((await t.app.inject({ method: "POST", url: `/v1/credential-requests/${id}/fulfil`, headers: s.headers, payload: { values: { username, password: SECRET } } })).statusCode).toBe(200);
      expect((await t.app.inject({ method: "GET", url: `/internal/instance/credential-requests/${id}`, headers: instHeaders(tok) })).json()).toMatchObject({ status: "fulfilled", kind: "site_login" });
    };
    await save("https://the-internet.herokuapp.com/login", "tomsmith");
    await save("https://github.com/login", "tomsmith");
    const v = await t.app.inject({ method: "GET", url: "/internal/instance/vault/connection:site_logins", headers: instHeaders(tok) });
    expect(v.statusCode).toBe(200);
    const sites = JSON.parse(v.json().values.logins).map((l: { site: string }) => l.site).sort();
    expect(sites).toEqual(["github.com", "the-internet.herokuapp.com"]);
    const names = (await t.app.inject({ method: "GET", url: "/v1/vault", headers: s.headers })).json().map((i: { name: string }) => i.name).sort();
    expect(names).toEqual(["github.com · tomsmith", "the-internet.herokuapp.com · tomsmith"]);
  });

  it("two logins added from Settings that share a username are both kept, named <site> · <username>", async () => {
    const s = await signup(t);
    const tok = instanceToken(t, s.auth.user.id);
    const add = async (site: string, username: string) => {
      const start = await t.app.inject({ method: "POST", url: "/v1/connections/site_logins/start", headers: s.headers, payload: {} });
      const shown = (await t.app.inject({ method: "GET", url: "/v1/credential-requests?status=pending", headers: s.headers })).json().find((r: { id: string }) => r.id === start.json().requestId);
      expect(shown.fields.find((f: { name: string }) => f.name === "site").secret).toBe(false); // the site is not a secret
      expect((await t.app.inject({ method: "POST", url: `/v1/credential-requests/${start.json().requestId}/fulfil`, headers: s.headers, payload: { values: { site, username, password: SECRET } } })).statusCode).toBe(200);
    };
    await add("github.com", "tomsmith");
    await add("gitlab.com", "tomsmith");
    const v = await t.app.inject({ method: "GET", url: "/internal/instance/vault/connection:site_logins", headers: instHeaders(tok) });
    expect(JSON.parse(v.json().values.logins).map((l: { site: string }) => l.site).sort()).toEqual(["github.com", "gitlab.com"]);
    const names = (await t.app.inject({ method: "GET", url: "/v1/vault", headers: s.headers })).json().map((i: { name: string }) => i.name).sort();
    expect(names).toEqual(["github.com · tomsmith", "gitlab.com · tomsmith"]);
  });

  it("declining Settings' Add sheet for Saved site logins keeps every saved login usable", async () => {
    const s = await signup(t);
    const tok = instanceToken(t, s.auth.user.id);
    const { id } = (await create(tok, siteReq("https://github.com/login"))).json();
    await t.app.inject({ method: "POST", url: `/v1/credential-requests/${id}/fulfil`, headers: s.headers, payload: { values: { username: "tom", password: SECRET } } });
    const logins = () => t.app.inject({ method: "GET", url: "/internal/instance/vault/connection:site_logins", headers: instHeaders(tok) });
    const start = await t.app.inject({ method: "POST", url: "/v1/connections/site_logins/start", headers: s.headers, payload: {} });
    expect(start.json().kind).toBe("secret");
    expect((await logins()).statusCode).toBe(200); // the open sheet doesn't take the saved ones away from the instance
    expect((await t.app.inject({ method: "POST", url: `/v1/credential-requests/${start.json().requestId}/decline`, headers: s.headers, payload: {} })).statusCode).toBe(204);
    const v = await logins();
    expect(v.statusCode).toBe(200);
    expect(JSON.parse(v.json().values.logins).map((l: { site: string }) => l.site)).toEqual(["github.com"]);
  });

  it("Continue with Google on a site login ends the request as social, stores nothing, and the instance sees the provider (QA-160)", async () => {
    const s = await signup(t);
    const other = await signup(t);
    const tok = instanceToken(t, s.auth.user.id);
    const { id } = (await create(tok, siteReq("https://www.instacart.com/login"))).json();
    const social = (h: Record<string, string>, provider: string, rid = id) => t.app.inject({ method: "POST", url: `/v1/credential-requests/${rid}/social`, headers: h, payload: { provider } });
    expect((await social(other.headers, "google")).statusCode).toBe(404);
    expect((await social(s.headers, "github")).statusCode).toBe(400);
    expect((await social(s.headers, "google")).statusCode).toBe(204);
    expect((await t.app.inject({ method: "GET", url: `/internal/instance/credential-requests/${id}`, headers: instHeaders(tok) })).json()).toEqual({ status: "social", kind: "site_login", provider: "google" });
    expect((await social(s.headers, "apple")).statusCode).toBe(409);
    expect((await t.app.inject({ method: "POST", url: `/v1/credential-requests/${id}/fulfil`, headers: s.headers, payload: { values: { username: "a", password: "b" } } })).statusCode).toBe(409);
    expect((await t.app.inject({ method: "GET", url: "/v1/vault", headers: s.headers })).json()).toEqual([]);
    // Only a website login can continue with a social account.
    const secret = (await t.app.inject({ method: "POST", url: "/internal/instance/credential-requests", headers: instHeaders(tok), payload: { service: "duffel", fields: [{ name: "api_key", label: "Key", secret: true }], reason: "r", scope: "s" } })).json();
    expect((await social(s.headers, "google", secret.id)).statusCode).toBe(400);
  });

  it("the Connections card names a site, continues with Apple, and the kept sign-in is per site, hidden, listed and removable (QA-160)", async () => {
    const s = await signup(t);
    const tok = instanceToken(t, s.auth.user.id);
    const start = await t.app.inject({ method: "POST", url: "/v1/connections/site_logins/start", headers: s.headers, payload: {} });
    const rid = start.json().requestId;
    const social = (payload: object) => t.app.inject({ method: "POST", url: `/v1/credential-requests/${rid}/social`, headers: s.headers, payload });
    expect((await social({ provider: "apple" })).statusCode).toBe(400);                       // the card must name a site
    expect((await social({ provider: "apple", site: "https://www.Uber.com/login" })).statusCode).toBe(204);
    expect((await t.app.inject({ method: "GET", url: `/internal/instance/credential-requests/${rid}`, headers: instHeaders(tok) })).json()).toMatchObject({ status: "social", provider: "apple" });
    const put = (payload: object) => t.app.inject({ method: "POST", url: "/internal/instance/browser-sessions", headers: instHeaders(tok), payload });
    const cookie = (domain: string, name = "sid") => ({ name, value: "v-" + domain, domain, path: "/", secure: true, httpOnly: true });
    expect((await put({ site: "uber.com", provider: "apple", cookies: [cookie(".uber.com")] })).statusCode).toBe(200);
    expect((await put({ site: "instacart.com", provider: "google", cookies: [cookie(".instacart.com")] })).statusCode).toBe(200);
    expect((await put({ site: "not a site", cookies: [cookie("x.com")] })).statusCode).toBe(400);
    // Per-site: each site reads only its own cookies; an unknown site has none.
    const read = (site: string) => t.app.inject({ method: "GET", url: `/internal/instance/browser-sessions/${site}`, headers: instHeaders(tok) });
    expect((await read("uber.com")).json().cookies).toEqual([cookie(".uber.com")]);
    expect((await read("instacart.com")).json().cookies[0].domain).toBe(".instacart.com");
    expect((await read("doordash.com")).statusCode).toBe(404);
    // Another user's instance never sees them.
    const other = await signup(t);
    expect((await t.app.inject({ method: "GET", url: "/internal/instance/browser-sessions/uber.com", headers: instHeaders(instanceToken(t, other.auth.user.id)) })).statusCode).toBe(404);
    // Cookies are hidden from the vault list; the rows say how the user signs in.
    expect((await t.app.inject({ method: "GET", url: "/v1/vault", headers: s.headers })).json().map((i: { service: string }) => i.service).sort()).toEqual(["site_logins", "site_logins"]);
    const rows = (await t.app.inject({ method: "GET", url: "/v1/site-logins", headers: s.headers })).json() as Array<{ id: string; site: string; method: string; hasSession: boolean }>;
    expect(rows.map((r) => [r.site, r.method, r.hasSession]).sort()).toEqual([["instacart.com", "google", true], ["uber.com", "apple", true]]);
    // Signing in again replaces, never duplicates.
    expect((await put({ site: "uber.com", provider: "apple", cookies: [cookie(".uber.com", "sid2")] })).statusCode).toBe(200);
    expect((await t.app.inject({ method: "GET", url: "/v1/site-logins", headers: s.headers })).json()).toHaveLength(2);
    expect((await read("uber.com")).json().cookies[0].name).toBe("sid2");
    // Remove: the row and its kept cookies go.
    const uber = rows.find((r) => r.site === "uber.com")!;
    expect((await t.app.inject({ method: "DELETE", url: `/v1/site-logins/${uber.id}`, headers: other.headers })).statusCode).toBe(404);
    const after = (await t.app.inject({ method: "GET", url: "/v1/site-logins", headers: s.headers })).json();
    const uber2 = after.find((r: { site: string }) => r.site === "uber.com");
    expect((await t.app.inject({ method: "DELETE", url: `/v1/site-logins/${uber2.id}`, headers: s.headers })).statusCode).toBe(204);
    expect((await read("uber.com")).statusCode).toBe(404);
    expect((await read("instacart.com")).statusCode).toBe(200);
    // Deleting the row from the Passwords & Logins list drops its cookies too.
    const insta = (await t.app.inject({ method: "GET", url: "/v1/site-logins", headers: s.headers })).json()[0];
    expect((await t.app.inject({ method: "DELETE", url: `/v1/vault/${insta.id}`, headers: s.headers })).statusCode).toBe(204);
    expect((await read("instacart.com")).statusCode).toBe(404);
  });

  it("a cancelled request can't be fulfilled; instance requests expire after 15 minutes", async () => {
    const s = await signup(t);
    const tok = instanceToken(t, s.auth.user.id);
    const { id } = (await create(tok, siteReq("https://example.com/login"))).json();
    const cancel = await t.app.inject({ method: "POST", url: `/internal/instance/credential-requests/${id}/cancel`, headers: instHeaders(tok) });
    expect(cancel.json()).toEqual({ status: "cancelled" });
    expect((await t.app.inject({ method: "POST", url: `/internal/instance/credential-requests/${id}/cancel`, headers: instHeaders(tok) })).statusCode).toBe(200);
    expect((await t.app.inject({ method: "POST", url: `/v1/credential-requests/${id}/fulfil`, headers: s.headers, payload: { values: { username: "a", password: "b" } } })).statusCode).toBe(409);
    const { id: id2 } = (await create(tok, siteReq("https://example.com/login"))).json();
    t.clock.advance(16 * 60_000);
    const login = await t.app.inject({ method: "POST", url: "/v1/auth/login", payload: { email: s.email, password: "correct horse battery", device: { name: "p", platform: "ios", publicKey: s.key.publicKey } } });
    const h = { authorization: `Bearer ${login.json().accessToken}` };
    expect((await t.app.inject({ method: "GET", url: "/v1/credential-requests?status=pending", headers: h })).json()).toEqual([]);
    expect((await t.app.inject({ method: "POST", url: `/v1/credential-requests/${id2}/fulfil`, headers: h, payload: { values: { username: "a", password: "b" } } })).statusCode).toBe(409);
  });
});
