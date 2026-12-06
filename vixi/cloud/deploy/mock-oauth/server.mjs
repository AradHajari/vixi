// A mock OAuth 2.0 provider and API for developing and testing Vixi's app connections (the
// `mockapp` connector, src/lib/connectors in the accounts service). Dependency-free; state is in memory.
//
//   PORT=9400 MOCK_CLIENT_ID=vixi-dev MOCK_CLIENT_SECRET=vixi-dev-secret node server.mjs
//
// OAuth: GET /authorize (a consent page; `decision=allow|deny` answers at once, for tests),
// POST /token (authorization_code with PKCE S256, refresh_token with rotation), POST /revoke,
// GET /userinfo. API: GET /api/me, GET|POST /api/notes. Test controls: POST /_test/expire-access
// (every access token stops working), POST /_test/revoke-all (every grant is revoked), GET /_test/state.
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";

const PORT = Number(process.env.PORT ?? 9400);
const CLIENT_ID = process.env.MOCK_CLIENT_ID ?? "vixi-dev";
const CLIENT_SECRET = process.env.MOCK_CLIENT_SECRET ?? "vixi-dev-secret";
const ACCESS_TTL_S = Number(process.env.MOCK_ACCESS_TTL_S ?? 3600);

const codes = new Map(); // code -> { user, redirectUri, challenge, scope, exp }
const access = new Map(); // token -> { user, grant, exp }
const refresh = new Map(); // token -> { user, grant, scope }
const revokedGrants = new Set();
const notes = new Map(); // user -> [{ id, text }]
const stats = { tokenExchanges: 0, refreshes: 0, revocations: 0, apiCalls: 0 };

const USERS = {
  ada: { sub: "mock-user-ada", email: "ada@mock.test", name: "Ada" },
  grace: { sub: "mock-user-grace", email: "grace@mock.test", name: "Grace" },
};

const token = (p) => `${p}_${randomBytes(18).toString("base64url")}`;
const send = (res, status, body, headers = {}) => {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", ...headers });
  res.end(body === undefined ? "" : JSON.stringify(body));
};
const redirect = (res, url) => {
  res.writeHead(302, { location: url });
  res.end();
};
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks).toString("utf8");
  if ((req.headers["content-type"] ?? "").includes("json")) return raw ? JSON.parse(raw) : {};
  return Object.fromEntries(new URLSearchParams(raw));
}

function clientOk(req, body) {
  const basic = /^Basic (.+)$/.exec(req.headers.authorization ?? "");
  const [id, secret] = basic ? Buffer.from(basic[1], "base64").toString().split(":") : [body.client_id, body.client_secret];
  return id === CLIENT_ID && secret === CLIENT_SECRET;
}

function issue(user, grant, scope) {
  const a = token("mock_at");
  const r = token("mock_rt");
  access.set(a, { user, grant, exp: Date.now() + ACCESS_TTL_S * 1000 });
  refresh.set(r, { user, grant, scope });
  return { access_token: a, refresh_token: r, token_type: "Bearer", expires_in: ACCESS_TTL_S, scope };
}

function bearer(req) {
  const t = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
  const entry = t && access.get(t);
  return entry && entry.exp > Date.now() && !revokedGrants.has(entry.grant) ? entry : undefined;
}

function finish(res, q, decision) {
  const target = new URL(q.get("redirect_uri"));
  target.searchParams.set("state", q.get("state") ?? "");
  if (decision !== "allow") {
    target.searchParams.set("error", "access_denied");
    target.searchParams.set("error_description", "The user denied access.");
    return redirect(res, target.toString());
  }
  const code = token("mock_code");
  const user = USERS[q.get("user") ?? "ada"] ? (q.get("user") ?? "ada") : "ada";
  codes.set(code, {
    user,
    redirectUri: q.get("redirect_uri"),
    challenge: q.get("code_challenge"),
    scope: q.get("scope") ?? "",
    exp: Date.now() + 60_000,
  });
  target.searchParams.set("code", code);
  redirect(res, target.toString());
}

async function handle(req, res) {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const q = url.searchParams;

  if (req.method === "GET" && url.pathname === "/authorize") {
    if (q.get("client_id") !== CLIENT_ID || !q.get("redirect_uri")) return send(res, 400, { error: "invalid_client" });
    if (q.get("decision")) return finish(res, q, q.get("decision"));
    const link = (decision, user) => {
      const n = new URLSearchParams(q);
      n.set("decision", decision);
      if (user) n.set("user", user);
      return `/authorize?${n}`;
    };
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    return res.end(`<!doctype html><title>Mock App</title><body style="font-family:system-ui;max-width:28rem;margin:4rem auto">
<h1>Mock App</h1><p>Vixi wants to use your Mock App notes (<code>${esc(q.get("scope") ?? "")}</code>).</p>
<p><a href="${esc(link("allow", "ada"))}">Allow as Ada</a> · <a href="${esc(link("allow", "grace"))}">Allow as Grace</a> · <a href="${esc(link("deny"))}">Deny</a></p></body>`);
  }

  if (req.method === "POST" && url.pathname === "/token") {
    const body = await readBody(req);
    if (!clientOk(req, body)) return send(res, 401, { error: "invalid_client" });
    if (body.grant_type === "authorization_code") {
      const entry = codes.get(body.code);
      codes.delete(body.code);
      if (!entry || entry.exp < Date.now() || entry.redirectUri !== body.redirect_uri) return send(res, 400, { error: "invalid_grant" });
      if (entry.challenge) {
        const expected = createHash("sha256").update(body.code_verifier ?? "").digest("base64url");
        if (expected !== entry.challenge) return send(res, 400, { error: "invalid_grant", error_description: "PKCE verification failed" });
      }
      stats.tokenExchanges++;
      return send(res, 200, issue(entry.user, token("grant"), entry.scope));
    }
    if (body.grant_type === "refresh_token") {
      const entry = refresh.get(body.refresh_token);
      if (!entry || revokedGrants.has(entry.grant)) return send(res, 400, { error: "invalid_grant" });
      refresh.delete(body.refresh_token); // rotation: each refresh token works once
      stats.refreshes++;
      return send(res, 200, issue(entry.user, entry.grant, entry.scope));
    }
    return send(res, 400, { error: "unsupported_grant_type" });
  }

  if (req.method === "POST" && url.pathname === "/revoke") {
    const body = await readBody(req);
    const entry = refresh.get(body.token) ?? access.get(body.token);
    if (entry) revokedGrants.add(entry.grant);
    stats.revocations++;
    return send(res, 200, {});
  }

  if (req.method === "POST" && url.pathname === "/_test/expire-access") {
    for (const entry of access.values()) entry.exp = 0;
    return send(res, 200, {});
  }
  if (req.method === "POST" && url.pathname === "/_test/revoke-all") {
    for (const entry of refresh.values()) revokedGrants.add(entry.grant);
    for (const entry of access.values()) revokedGrants.add(entry.grant);
    return send(res, 200, {});
  }
  if (req.method === "GET" && url.pathname === "/_test/state") {
    return send(res, 200, { ...stats, liveGrants: new Set([...refresh.values()].map((r) => r.grant).filter((g) => !revokedGrants.has(g))).size });
  }

  const who = bearer(req);
  if (url.pathname === "/userinfo" || url.pathname.startsWith("/api/")) {
    if (!who) return send(res, 401, { error: "invalid_token" });
    stats.apiCalls++;
    const user = USERS[who.user];
    if (url.pathname === "/userinfo" || url.pathname === "/api/me") return send(res, 200, user);
    if (url.pathname === "/api/notes" && req.method === "GET") return send(res, 200, { notes: notes.get(who.user) ?? [] });
    if (url.pathname === "/api/notes" && req.method === "POST") {
      const body = await readBody(req);
      const list = notes.get(who.user) ?? [];
      const note = { id: String(list.length + 1), text: String(body.text ?? "") };
      notes.set(who.user, [...list, note]);
      return send(res, 201, note);
    }
  }
  if (url.pathname === "/health") return send(res, 200, { ok: true });
  send(res, 404, { error: "not_found" });
}

export function start(port = PORT) {
  const server = createServer((req, res) => {
    handle(req, res).catch((err) => send(res, 500, { error: "server_error", error_description: String(err) }));
  });
  return new Promise((resolve) => server.listen(port, "0.0.0.0", () => resolve(server)));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  start().then(() => console.log(`mock-oauth listening on :${PORT}`));
}
