// A stand-in for Vixi AI production (tavix.dev, api.tavix.dev, edge.tavix.dev) for the store screenshots: config.json,
// node pairing, token refresh, the approval page and the edge socket that speaks HNP, plus the demo sites the
// screenshots show. HTTPS with a throwaway self-signed certificate; Chromium maps the host names here with
// --host-resolver-rules, so the extension runs its real production configuration (https://tavix.dev) unchanged.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";

const HERE = dirname(fileURLToPath(import.meta.url));
const b64u = (b) => Buffer.from(b).toString("base64url");
const jwt = (sub, ttlS) => `${b64u(JSON.stringify({ alg: "HS256", typ: "JWT" }))}.${b64u(JSON.stringify({ sub, exp: Math.floor(Date.now() / 1000) + ttlS }))}.demo`;

export const DEVICE_ID = "3d2b8f4e-5a61-4c0e-9f7a-2e8c1b6d4a90";
export const PAIR_CODE = "KQ7M-4TZP";

/** Demo pages by host + path. */
const PAGES = {
  "osterialumen.example/reserve": "reserve.html",
  "orbitair.example/check-in": "checkin.html",
  "blank.example/": "blank.html",
};

export class FakeVixi {
  port = 0;
  pairings = new Map();
  socket = null;
  registered = false;
  #pending = new Map();
  #seq = 1;
  #dir = mkdtempSync(join(tmpdir(), "vixi-store-shots-tls-"));
  #wss = new WebSocketServer({ noServer: true, handleProtocols: (p) => (p.has("bearer") ? "bearer" : false) });
  #tokens = new Set();
  #http;

  async start() {
    const key = join(this.#dir, "key.pem");
    const cert = join(this.#dir, "cert.pem");
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, "-days", "1", "-subj", "/CN=tavix.dev",
      "-addext", "subjectAltName=DNS:tavix.dev,DNS:*.tavix.dev,DNS:*.example"], { stdio: "ignore" });
    this.#http = createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (req, res) => void this.#route(req, res));
    this.#http.on("upgrade", (req, socket, head) => {
      const proto = String(req.headers["sec-websocket-protocol"] ?? "").split(",").map((s) => s.trim());
      const token = proto[0] === "bearer" ? proto[1] : undefined;
      if (!req.url?.startsWith("/v1/connect") || !token || !this.#tokens.has(token)) {
        socket.write("HTTP/1.1 401 Unauthorized\r\nconnection: close\r\n\r\n");
        socket.destroy();
        return;
      }
      this.#wss.handleUpgrade(req, socket, head, (ws) => this.#onSocket(ws));
    });
    await new Promise((r) => this.#http.listen(0, "127.0.0.1", r));
    this.port = this.#http.address().port;
    return this.port;
  }

  async stop() {
    for (const c of this.#wss.clients) c.terminate();
    await new Promise((r) => this.#http.close(() => r()));
    rmSync(this.#dir, { recursive: true, force: true });
  }

  /** The user clicks Allow in the Vixi AI app. */
  approve(code = PAIR_CODE) {
    for (const p of this.pairings.values()) if (p.code === code && p.state === "pending") p.state = "approved";
  }

  /** Sends tool.invoke to the extension and resolves with {call_id, ok, result}. */
  invoke(tool, args = {}, timeout_s = 60) {
    if (!this.socket) throw new Error("extension not connected");
    const id = `s${this.#seq++}`;
    return new Promise((resolve) => {
      this.#pending.set(id, resolve);
      this.socket.send(JSON.stringify({ ch: "hands", kind: "rpc", body: { jsonrpc: "2.0", id, method: "tool.invoke", params: { call_id: `c-${id}`, tool, args, timeout_s } } }));
    });
  }

  #onSocket(ws) {
    this.socket = ws;
    ws.send(JSON.stringify({ ch: "presence", kind: "instance", body: { status: "running" } }));
    ws.on("message", (raw) => {
      const f = JSON.parse(String(raw));
      if (f.ch === "ping") ws.send(JSON.stringify({ ch: "pong", kind: "pong" }));
      if (f.ch !== "hands" || !f.body) return;
      const b = f.body;
      if (b.method === "node.register") {
        this.registered = true;
        ws.send(JSON.stringify({ ch: "hands", kind: "rpc", body: { jsonrpc: "2.0", id: b.id, result: { ok: true } } }));
      } else if ("id" in b && !b.method) {
        const done = this.#pending.get(String(b.id));
        this.#pending.delete(String(b.id));
        done?.(b.result ?? { ok: false, result: { error: b.error } });
      }
    });
    ws.on("close", () => {
      if (this.socket === ws) this.socket = null;
    });
  }

  async #route(req, res) {
    const host = String(req.headers.host ?? "").replace(/:\d+$/, "");
    const u = new URL(req.url ?? "/", `https://${host}`);
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
    const json = (status, v) => res.writeHead(status, { "content-type": "application/json", "access-control-allow-origin": "*" }).end(JSON.stringify(v));
    const html = (s) => res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(s);
    const key = `${req.method} ${u.pathname}`;
    if (host === "tavix.dev" && key === "GET /config.json") return json(200, { apiUrl: "https://api.tavix.dev", edgeUrl: "https://edge.tavix.dev", webUrl: "https://tavix.dev" });
    if (host === "tavix.dev" && key === "GET /app/connect/browser") return html(readFileSync(join(HERE, "pages/approve.html"), "utf8"));
    if (host === "api.tavix.dev") {
      if (key === "POST /v1/nodes/pair/start") {
        const id = crypto.randomUUID();
        this.pairings.set(id, { code: PAIR_CODE, name: body.name, state: "pending" });
        return json(200, { code: PAIR_CODE, pairingId: id, expiresIn: 600 });
      }
      if (key === "POST /v1/nodes/pair/poll") {
        const p = this.pairings.get(body.pairingId);
        if (!p) return json(404, { error: { code: "not_found", message: "Pairing not found" } });
        if (p.state !== "approved") return json(200, { state: "pending" });
        p.state = "delivered";
        const access = jwt(DEVICE_ID, 3600);
        this.#tokens.add(access);
        return json(200, { state: "approved", deviceId: DEVICE_ID, accessToken: access, refreshToken: "demo-refresh" });
      }
      if (key === "POST /v1/auth/refresh") {
        const access = jwt(DEVICE_ID, 3600);
        this.#tokens.add(access);
        return json(200, { accessToken: access, refreshToken: "demo-refresh", device: { id: DEVICE_ID }, expiresIn: 3600 });
      }
    }
    const page = PAGES[`${host}${u.pathname}`];
    if (page && req.method === "GET") return html(readFileSync(join(HERE, "pages", page), "utf8"));
    if (u.pathname === "/favicon.ico") return res.writeHead(204).end();
    json(404, { error: { code: "not_found", message: `${host} ${key}` } });
  }
}
