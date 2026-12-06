// A fake Hermes site + control plane + edge for the extension E2E: config.json, node pairing, token refresh,
// device revoke, the approval page the extension opens, test pages, and ws /v1/connect that speaks HNP.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import * as ed from "@noble/ed25519";
import { sha512 } from "@noble/hashes/sha512";
import { WebSocketServer, type WebSocket } from "ws";

ed.etc.sha512Sync = (...m: Uint8Array[]) => sha512(ed.etc.concatBytes(...m));

const b64u = (b: Buffer | Uint8Array) => Buffer.from(b).toString("base64url");
const jwt = (sub: string, ttlS: number) =>
  `${b64u(Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })))}.${b64u(Buffer.from(JSON.stringify({ sub, exp: Math.floor(Date.now() / 1000) + ttlS })))}.fake`;

export const DEVICE_ID = "6f0c2a9e-1b7d-4c55-9a4e-0d6c1f2b3a4c";

export interface InvokeResult { call_id: string; ok: boolean; result: Record<string, unknown> & { error?: { code: string; message: string } }; truncated: boolean }

const FORM_PAGE = `<!doctype html><html><head><title>Hermes test form</title>
<style>body{font:16px sans-serif;margin:24px} .spacer{height:2400px} #covered-note{color:#666}</style></head><body>
<header><nav aria-label="Primary"><a href="/test/page2.html">Second page</a></nav></header>
<main>
  <h1>Test form</h1>
  <p id="hello-out">Nobody clicked yet.</p>
  <button id="hello" onclick="document.getElementById('hello-out').textContent='Hello clicked ' + (event.isTrusted ? 'trusted' : 'synthetic')">Say hello</button>
  <form id="f" onsubmit="event.preventDefault(); document.getElementById('submitted').textContent='Submitted: ' + document.getElementById('name').value">
    <label for="name">Your name</label> <input id="name" name="name" placeholder="Name" value="placeholder">
    <label>Secret <input id="pw" type="password" name="pw" value="s3cret"></label>
    <label for="fruit">Fruit</label>
    <select id="fruit" name="fruit" onchange="document.getElementById('fruit-out').textContent='Fruit: '+this.value">
      <option value="a">Apple</option><option value="b">Banana</option><option value="c">Cherry</option>
    </select>
    <button type="submit">Send</button>
  </form>
  <p id="submitted"></p>
  <p id="fruit-out"></p>
  <p id="keys"></p>
  <div class="spacer"></div>
  <p>Bottom of the page</p>
</main>
<script>
  document.getElementById('name').addEventListener('keydown', (e) => { document.getElementById('keys').textContent += e.key + (e.isTrusted ? '*' : '') + ' '; });
  setTimeout(() => { const p = document.createElement('p'); p.textContent = 'Delayed content arrived'; document.querySelector('main').prepend(p); }, 1200);
</script>
</body></html>`;

// The page for the browser-agent abilities spec (e2e/abilities.spec.ts): modifiers, triple click, key repeat, a scroll pane,
// form controls, a drop zone, console messages and a fetch to watch.
export const ABILITIES_PAGE = `<!doctype html><html><head><title>Abilities page</title>
<style>body{font:16px sans-serif;margin:16px} #pane{height:120px;overflow:auto;border:1px solid #999;width:300px} #pane .tall{height:1500px}
#tri{width:420px} #drop{width:200px;height:60px;border:2px dashed #888}</style></head><body>
<nav><a href="/test/page2.html">Nav link</a></nav>
<h1>Abilities page</h1>
<article id="art"><p>${"The quick brown fox jumps over the lazy dog and keeps running through the field. ".repeat(6)}</p></article>
<footer>Footer junk text</footer>
<p id="tri">Triple click selects this whole paragraph of text for you.</p>
<button id="mod">Mod click</button> <span id="mods"></span>
<form id="f" onsubmit="event.preventDefault()">
  <input id="q" type="search" aria-label="Search" placeholder="Search products">
  <label for="news">Newsletter</label><input type="checkbox" id="news">
  <label for="country">Country</label><select id="country"><option value="us">United States</option><option value="ca">Canada</option></select>
  <label for="tags">Tags</label><select id="tags" multiple><option value="a">Alpha</option><option value="b">Beta</option><option value="c">Gamma</option></select>
  <label for="when">Delivery date</label><input id="when" type="date">
  <textarea id="ta" aria-label="Notes"></textarea>
</form>
<div id="pane"><div class="tall">pane content</div></div> <span id="wheel"></span>
<div id="drop" aria-label="Drop zone">Drop files here</div> <span id="dropped"></span>
<script>
  document.getElementById('mod').addEventListener('click', (e) => { document.getElementById('mods').textContent = [e.metaKey && 'meta', e.shiftKey && 'shift', e.isTrusted ? 'trusted' : 'synthetic'].filter(Boolean).join('+'); });
  document.getElementById('pane').addEventListener('wheel', () => { document.getElementById('wheel').textContent = 'wheel'; }, { passive: true });
  const drop = document.getElementById('drop');
  drop.addEventListener('dragover', (e) => e.preventDefault());
  drop.addEventListener('drop', (e) => { e.preventDefault(); document.getElementById('dropped').textContent = [...e.dataTransfer.files].map((f) => f.name).join(','); });
  console.log('hello log');
  console.error('boom error');
  fetch('/test/page2.html?x=1').then((r) => r.text());
</script>
</body></html>`;

const PAGE2 = `<!doctype html><html><head><title>Second page</title></head><body><h1>Second page</h1><a href="/test/form.html">Back to form</a></body></html>`;

const APPROVE_PAGE = (code: string) => `<!doctype html><html><head><title>Connect your browser</title></head><body>
<h1>Allow this browser?</h1><p id="code">${code}</p><button id="allow">Allow</button></body></html>`;

export class FakeHermes {
  url = "";
  private http = createServer((req, res) => void this.route(req, res));
  private wss = new WebSocketServer({ noServer: true, handleProtocols: (p) => (p.has("bearer") ? "bearer" : false) });
  pairings = new Map<string, { code: string; publicKey: string; name: string; os: string; state: "pending" | "approved" | "delivered" }>();
  validTokens = new Set<string>();
  revoked = false;
  requests: string[] = [];
  socket: WebSocket | null = null;
  registers: Array<Record<string, unknown>> = [];
  heartbeats = 0;
  private pending = new Map<string, (r: unknown) => void>();
  private waiters: Array<() => void> = [];
  private seq = 1;
  publicKey = "";

  async start(): Promise<string> {
    this.http.on("upgrade", (req, socket, head) => {
      const u = new URL(req.url ?? "/", "http://x");
      const proto = String(req.headers["sec-websocket-protocol"] ?? "").split(",").map((s) => s.trim());
      const token = proto[0] === "bearer" ? proto[1] : undefined;
      if (u.pathname !== "/v1/connect" || !token || !this.validTokens.has(token) || this.revoked) {
        socket.write("HTTP/1.1 401 Unauthorized\r\nconnection: close\r\n\r\n");
        socket.destroy();
        return;
      }
      this.wss.handleUpgrade(req, socket, head, (ws) => this.onSocket(ws));
    });
    await new Promise<void>((r) => this.http.listen(0, "127.0.0.1", r));
    this.url = `http://127.0.0.1:${(this.http.address() as AddressInfo).port}`;
    return this.url;
  }

  async stop() {
    for (const c of this.wss.clients) c.terminate();
    await new Promise<void>((r) => this.http.close(() => r()));
  }

  /** The server ends the socket: a code closes it politely (4002 sleeping, 4004 token expired), none cuts the line. */
  drop(code?: number) {
    if (code) this.socket?.close(code, "test");
    else this.socket?.terminate();
  }

  private notify() {
    const w = this.waiters;
    this.waiters = [];
    for (const f of w) f();
  }

  async until(cond: () => boolean, ms = 20_000, what = "condition") {
    const t0 = Date.now();
    while (!cond()) {
      if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
      await Promise.race([new Promise<void>((r) => this.waiters.push(r)), new Promise((r) => setTimeout(r, 100))]);
    }
  }

  private onSocket(ws: WebSocket) {
    this.socket = ws;
    ws.send(JSON.stringify({ ch: "presence", kind: "instance", body: { status: "running", lastActiveAt: null, wokeAt: null, image: null, node: null } }));
    ws.on("message", (raw) => {
      const f = JSON.parse(String(raw)) as { ch: string; kind: string; body?: Record<string, unknown> };
      if (f.ch === "ping") ws.send(JSON.stringify({ ch: "pong", kind: "pong" }));
      if (f.ch !== "hands" || !f.body) return;
      const b = f.body;
      if (b.method === "node.register") {
        this.registers.push(b.params as Record<string, unknown>);
        ws.send(JSON.stringify({ ch: "hands", kind: "rpc", body: { jsonrpc: "2.0", id: b.id, result: { ok: true } } }));
      } else if (b.method === "node.heartbeat") this.heartbeats++;
      else if ("id" in b && !b.method) this.pending.get(String(b.id))?.(b.result ?? { error: b.error });
      this.notify();
    });
    ws.on("close", () => {
      if (this.socket === ws) this.socket = null;
      this.notify();
    });
    this.notify();
  }

  /** Sends tool.invoke over hands and resolves with the {call_id, ok, result, truncated} payload. */
  invoke(tool: string, args: Record<string, unknown> = {}, timeout_s = 45): Promise<InvokeResult> {
    if (!this.socket) throw new Error("extension not connected");
    const id = `t${this.seq++}`;
    const t0 = Date.now();
    return new Promise((resolve) => {
      this.pending.set(id, (r) => {
        if (process.env.E2E_DEBUG) console.log(`${tool} ${JSON.stringify(args).slice(0, 80)} -> ${Date.now() - t0} ms ${JSON.stringify(r).slice(0, 160)}`);
        resolve(r as InvokeResult);
      });
      this.socket!.send(JSON.stringify({ ch: "hands", kind: "rpc", body: { jsonrpc: "2.0", id, method: "tool.invoke", params: { call_id: `c-${id}`, tool, args, timeout_s } } }));
    });
  }

  approve(code: string) {
    for (const p of this.pairings.values()) if (p.code === code && p.state === "pending") {
      p.state = "approved";
      return true;
    }
    return false;
  }

  private async route(req: IncomingMessage, res: ServerResponse) {
    const u = new URL(req.url ?? "/", this.url);
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
    this.requests.push(`${req.method} ${u.pathname}`);
    const json = (status: number, v: unknown) => {
      res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(v));
    };
    const html = (s: string) => res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(s);
    const key = `${req.method} ${u.pathname}`;
    try {
      if (key === "GET /config.json") return json(200, { apiUrl: this.url, edgeUrl: this.url, androidApkUrl: null, webUrl: null });
      // What Options reads before it asks "Trust this server?" (packages/client/src/server.ts).
      if (key === "GET /.well-known/vixi.json") return json(200, { service: "vixi", edition: "self-hosted", version: "e2e", apiUrl: this.url, edgeUrl: this.url, webUrl: this.url });
      if (key === "POST /v1/nodes/pair/start") {
        const id = crypto.randomUUID();
        const code = "WXYZ-2345";
        this.publicKey = body.publicKey;
        this.pairings.set(id, { code, publicKey: body.publicKey, name: body.name, os: body.os, state: "pending" });
        return json(200, { code, pairingId: id, expiresIn: 600 });
      }
      if (key === "POST /v1/nodes/pair/approve") return json(this.approve(body.code) ? 200 : 404, { deviceId: DEVICE_ID });
      if (key === "POST /v1/nodes/pair/poll") {
        const p = this.pairings.get(body.pairingId);
        if (!p) return json(404, { error: { code: "not_found", message: "Pairing not found" } });
        if (p.state === "pending") return json(200, { state: "pending" });
        if (p.state === "delivered") return json(200, { state: "approved", deviceId: DEVICE_ID });
        p.state = "delivered";
        const access = jwt(DEVICE_ID, 900);
        this.validTokens.add(access);
        return json(200, { state: "approved", deviceId: DEVICE_ID, accessToken: access, refreshToken: "refresh-1" });
      }
      if (key === "POST /v1/auth/refresh") {
        const ok = ed.verify(Buffer.from(body.sig, "base64url"), new TextEncoder().encode(`refresh:${body.deviceId}:${body.ts}`), Buffer.from(this.publicKey, "base64url"));
        if (!ok || this.revoked) return json(401, { error: { code: "unauthorized", message: "Device revoked" } });
        const access = jwt(DEVICE_ID, 900);
        this.validTokens.add(access);
        return json(200, { accessToken: access, refreshToken: "refresh-2", device: { id: DEVICE_ID }, expiresIn: 900 });
      }
      if (req.method === "DELETE" && u.pathname === `/v1/devices/${DEVICE_ID}`) {
        this.revoked = true;
        this.socket?.close(4003, "revoked");
        res.writeHead(204).end();
        return;
      }
      if (key === "GET /app/connect/browser") return html(APPROVE_PAGE(u.searchParams.get("code") ?? ""));
      if (key === "GET /test/form.html") return html(FORM_PAGE);
      if (key === "GET /test/abilities.html") return html(ABILITIES_PAGE);
      if (key === "GET /test/page2.html") return html(PAGE2);
      if (key === "GET /test/blank.html") return html(`<!doctype html><html><head><title>Blank link</title></head><body><a href="/test/page2.html" target="_blank">Open in a new tab</a></body></html>`);
      json(404, { error: { code: "not_found", message: key } });
    } finally {
      this.notify();
    }
  }
}
