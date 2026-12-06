// A test identity provider for single sign-on, with Node built-ins only:
//
// - OIDC: discovery, /authorize (signs in whoever the test says, no login page), /token (checks the
//   client secret, redirect URI and PKCE), /jwks, /userinfo. ID tokens are RS256.
// - DNS: a UDP server answering TXT queries from records the test sets, so a domain verification
//   (`_vixi-sso-<provider>.<domain>`) resolves without touching real DNS.
// - Control API: POST /control/identity {email, name}, POST /control/txt {name, value}.
//
// Used in-process by the integration tests (startMockIdp) and as a dev compose service for the
// Playwright e2e (`node server.mjs`, configured by MOCK_IDP_* env). Never deploy it.

import { createHash, generateKeyPairSync, randomBytes, createSign } from "node:crypto";
import dgram from "node:dgram";
import http from "node:http";
import { pathToFileURL } from "node:url";

const b64url = (buf) => Buffer.from(buf).toString("base64url");

function signJwt(payload, privateKey, kid) {
  const head = b64url(JSON.stringify({ alg: "RS256", typ: "JWT", kid }));
  const body = b64url(JSON.stringify(payload));
  const signer = createSign("RSA-SHA256");
  signer.update(`${head}.${body}`);
  return `${head}.${body}.${b64url(signer.sign(privateKey))}`;
}

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return Buffer.concat(chunks).toString("utf8");
}

function send(res, status, body, headers = {}) {
  const isJson = typeof body !== "string";
  res.writeHead(status, { "content-type": isJson ? "application/json" : "text/plain", "cache-control": "no-store", ...headers });
  res.end(isJson ? JSON.stringify(body) : body);
}

// DNS (RFC 1035): just enough to answer one TXT question.
function parseQuestion(msg) {
  let off = 12;
  const labels = [];
  while (off < msg.length) {
    const len = msg[off];
    if (len === 0) break;
    labels.push(msg.subarray(off + 1, off + 1 + len).toString("ascii"));
    off += len + 1;
  }
  const end = off + 1;
  return { name: labels.join(".").toLowerCase(), qtype: msg.readUInt16BE(end), questionEnd: end + 4 };
}

function dnsAnswer(msg, values) {
  const { questionEnd } = parseQuestion(msg);
  const header = Buffer.alloc(12);
  msg.copy(header, 0, 0, 2); // id
  const rd = msg[2] & 0x01;
  header[2] = 0x84 | rd; // response, authoritative, recursion desired echoed
  header[3] = values.length ? 0x00 : 0x03; // NOERROR or NXDOMAIN
  header.writeUInt16BE(1, 4);
  header.writeUInt16BE(values.length, 6);
  const question = msg.subarray(12, questionEnd);
  const answers = values.map((v) => {
    const txt = Buffer.from(v, "utf8");
    const rr = Buffer.alloc(12);
    rr.writeUInt16BE(0xc00c, 0); // pointer to the question name
    rr.writeUInt16BE(16, 2); // TXT
    rr.writeUInt16BE(1, 4); // IN
    rr.writeUInt32BE(5, 6); // TTL
    rr.writeUInt16BE(txt.length + 1, 10);
    return Buffer.concat([rr, Buffer.from([txt.length]), txt]);
  });
  return Buffer.concat([header, question, ...answers]);
}

/**
 * Start the IdP. `issuer` defaults to http://<host>:<port>. Returns its address and controls.
 * @param {{ host?: string, port?: number, dnsPort?: number, issuer?: string, clientId?: string, clientSecret?: string }} [opts]
 */
export async function startMockIdp(opts = {}) {
  const host = opts.host ?? "127.0.0.1";
  const clientId = opts.clientId ?? "vixi-test-client";
  const clientSecret = opts.clientSecret ?? "vixi-test-secret";
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const kid = b64url(randomBytes(8));
  const jwk = { ...publicKey.export({ format: "jwk" }), kid, use: "sig", alg: "RS256" };
  const txt = new Map(); // name -> [values]
  let identity = null; // { email, name, sub }
  const codes = new Map(); // code -> { identity, redirectUri, challenge, nonce }
  const tokens = new Map(); // access token -> identity
  const log = [];
  let issuer = opts.issuer;

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", issuer);
      const path = url.pathname;
      log.push(`${req.method} ${path}`);
      if (path === "/.well-known/openid-configuration") {
        return send(res, 200, {
          issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          userinfo_endpoint: `${issuer}/userinfo`,
          jwks_uri: `${issuer}/jwks`,
          response_types_supported: ["code"],
          subject_types_supported: ["public"],
          id_token_signing_alg_values_supported: ["RS256"],
          scopes_supported: ["openid", "email", "profile"],
          token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post"],
          code_challenge_methods_supported: ["S256"],
          claims_supported: ["sub", "email", "email_verified", "name"],
        });
      }
      if (path === "/jwks") return send(res, 200, { keys: [jwk] });
      if (path === "/authorize") {
        const q = url.searchParams;
        if (q.get("client_id") !== clientId) return send(res, 400, "unknown client_id");
        const redirectUri = q.get("redirect_uri");
        if (!redirectUri) return send(res, 400, "redirect_uri required");
        const hint = q.get("login_hint");
        const who = identity ?? (hint ? { email: hint, name: hint.split("@")[0] } : null);
        if (!who) return send(res, 400, "no identity set: POST /control/identity first");
        const code = b64url(randomBytes(18));
        const sub = who.sub ?? createHash("sha256").update(who.email).digest("hex").slice(0, 24);
        codes.set(code, { identity: { ...who, sub }, redirectUri, challenge: q.get("code_challenge"), nonce: q.get("nonce") });
        const back = new URL(redirectUri);
        back.searchParams.set("code", code);
        const state = q.get("state");
        if (state) back.searchParams.set("state", state);
        res.writeHead(302, { location: back.toString() });
        return res.end();
      }
      if (path === "/token" && req.method === "POST") {
        const form = new URLSearchParams(await readBody(req));
        let id = form.get("client_id");
        let secret = form.get("client_secret");
        const basic = /^Basic (.+)$/i.exec(req.headers.authorization ?? "");
        if (basic) {
          const [u, p] = Buffer.from(basic[1], "base64").toString("utf8").split(":");
          id = decodeURIComponent(u ?? "");
          secret = decodeURIComponent(p ?? "");
        }
        if (id !== clientId || secret !== clientSecret) return send(res, 401, { error: "invalid_client" });
        const entry = codes.get(form.get("code") ?? "");
        codes.delete(form.get("code") ?? "");
        if (!entry || form.get("grant_type") !== "authorization_code") return send(res, 400, { error: "invalid_grant" });
        if (entry.redirectUri !== form.get("redirect_uri")) return send(res, 400, { error: "invalid_grant", error_description: "redirect_uri" });
        if (entry.challenge) {
          const verifier = form.get("code_verifier") ?? "";
          if (createHash("sha256").update(verifier).digest("base64url") !== entry.challenge) {
            return send(res, 400, { error: "invalid_grant", error_description: "pkce" });
          }
        }
        const now = Math.floor(Date.now() / 1000);
        const who = entry.identity;
        const idToken = signJwt(
          {
            iss: issuer,
            aud: clientId,
            sub: who.sub,
            email: who.email,
            email_verified: true,
            name: who.name,
            iat: now,
            exp: now + 300,
            ...(entry.nonce ? { nonce: entry.nonce } : {}),
          },
          privateKey,
          kid,
        );
        const accessToken = b64url(randomBytes(24));
        tokens.set(accessToken, who);
        return send(res, 200, { access_token: accessToken, token_type: "Bearer", expires_in: 300, id_token: idToken, scope: "openid email profile" });
      }
      if (path === "/userinfo") {
        const who = tokens.get((req.headers.authorization ?? "").replace(/^Bearer /i, ""));
        if (!who) return send(res, 401, { error: "invalid_token" });
        return send(res, 200, { sub: who.sub, email: who.email, email_verified: true, name: who.name });
      }
      if (path === "/control/identity" && req.method === "POST") {
        const body = JSON.parse((await readBody(req)) || "null");
        identity = body && body.email ? { email: String(body.email), name: String(body.name ?? body.email) } : null;
        return send(res, 204, "");
      }
      if (path === "/control/txt" && req.method === "POST") {
        const { name, value } = JSON.parse(await readBody(req));
        const key = String(name).toLowerCase().replace(/\.$/, "");
        txt.set(key, [...(txt.get(key) ?? []), String(value)]);
        return send(res, 204, "");
      }
      if (path === "/control/health") return send(res, 200, { ok: true });
      return send(res, 404, "not found");
    } catch (err) {
      return send(res, 500, String(err && err.stack ? err.stack : err));
    }
  });

  const dns = dgram.createSocket("udp4");
  dns.on("message", (msg, rinfo) => {
    try {
      const q = parseQuestion(msg);
      const values = q.qtype === 16 ? (txt.get(q.name) ?? []) : [];
      log.push(`DNS ${q.name} ${q.qtype} -> ${values.length}`);
      dns.send(dnsAnswer(msg, values), rinfo.port, rinfo.address);
    } catch {
      // A malformed query gets no answer, as from a real server.
    }
  });

  await new Promise((resolve) => server.listen(opts.port ?? 0, host, resolve));
  await new Promise((resolve) => dns.bind(opts.dnsPort ?? 0, host, resolve));
  const port = server.address().port;
  const dnsPort = dns.address().port;
  issuer = issuer ?? `http://${host === "0.0.0.0" ? "127.0.0.1" : host}:${port}`;

  return {
    issuer,
    clientId,
    clientSecret,
    port,
    dnsServer: `${host === "0.0.0.0" ? "127.0.0.1" : host}:${dnsPort}`,
    log,
    setIdentity(who) {
      identity = who;
    },
    setTxt(name, value) {
      const key = name.toLowerCase();
      txt.set(key, [...(txt.get(key) ?? []), value]);
    },
    async close() {
      await new Promise((resolve) => server.close(resolve));
      await new Promise((resolve) => dns.close(resolve));
    },
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const idp = await startMockIdp({
    host: process.env.MOCK_IDP_HOST ?? "0.0.0.0",
    port: Number(process.env.MOCK_IDP_PORT ?? 9400),
    dnsPort: Number(process.env.MOCK_IDP_DNS_PORT ?? 5353),
    issuer: process.env.MOCK_IDP_ISSUER,
    clientId: process.env.MOCK_IDP_CLIENT_ID,
    clientSecret: process.env.MOCK_IDP_CLIENT_SECRET,
  });
  process.stdout.write(`mock IdP: ${idp.issuer} (DNS on ${idp.dnsServer})\n`);
}
