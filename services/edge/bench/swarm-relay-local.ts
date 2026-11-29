// Live proof of SWARM.md §14.2 against a running local stack (`DEV_SLOT=<n> scripts/dev up`), not a test double:
//  1. instance tunnel frames {t:"event", kind:"swarm.event"} reach TWO signed-in sockets of the same person (two devices)
//     as `swarm.event`, never another person's; latency frame → socket, Redis commands per event, edge CPU per 1k events;
//  2. control's instance-event route: swarm_ask → `swarm.ask` on both sockets + exactly one helper_input push (a fake
//     Expo endpoint run here; control must run with PUSH_PROVIDER=expo EXPO_PUSH_URL=<this>), swarm_ask_done →
//     `swarm.ask.done`, a late ask copy is dropped, no push while the chat is on screen;
//  3. `x-hermes-no-wake: 1` on a sleeping instance: 503 asleep, no wake; without it the request wakes as before.
// Person A's instance is put to sleep and its tunnel is played by this script (token_hash set in the LOCAL DB only).
// Usage (from services/edge): DEV_SLOT=5 npx tsx bench/swarm-relay-local.ts --out <file.json>
import { execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import { dirname } from "node:path";
import { Redis } from "ioredis";
import WebSocket from "ws";

const SLOT = Number(process.env.DEV_SLOT ?? 5);
const ROOT = new URL("../../../", import.meta.url).pathname;
const API = `http://127.0.0.1:${18080 + 1000 * SLOT}`;
const EDGE = `http://127.0.0.1:${18081 + 1000 * SLOT}`;
const EDGE_WS = EDGE.replace("http", "ws");
const EXPO_PORT = Number(process.env.FAKE_EXPO_PORT ?? 18991 + 1000 * SLOT);
const outIdx = process.argv.indexOf("--out");
const OUT = outIdx > 0 ? process.argv[outIdx + 1]! : null;

const envFile = (f: string) => Object.fromEntries(readFileSync(f, "utf8").split("\n").filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).replace(/^'|'$/g, "")]));
const edgeEnv = envFile(`${ROOT}.dev/run.${SLOT}/edge.env`);
const redis = new Redis(edgeEnv.REDIS_URL!);
const PG = `vixi-dev-s${SLOT}-postgres-1`;
const sql = (q: string) => execFileSync("docker", ["--context", "orbstack", "exec", PG, "psql", "-qtA", "-U", "hermes", "-d", "hermes", "-c", q]).toString().trim();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const pct = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s.length ? +s[Math.min(s.length - 1, Math.floor(p * s.length))]!.toFixed(2) : null; };
const stats = (xs: number[]) => ({ n: xs.length, p50: pct(xs, 0.5), p95: pct(xs, 0.95), p99: pct(xs, 0.99), max: pct(xs, 1) });
const ev: Record<string, unknown> = { slot: SLOT, at: new Date().toISOString() };
const check = (name: string, ok: boolean, detail?: unknown) => { (ev.checks ??= []) as unknown[]; (ev.checks as unknown[]).push({ name, ok, ...(detail !== undefined ? { detail } : {}) }); console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail !== undefined ? ` ${JSON.stringify(detail)}` : ""}`); };

async function api(method: string, path: string, body?: unknown, auth?: string, base = API, headers: Record<string, string> = {}) {
  const r = await fetch(base + path, { method, headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(auth ? { authorization: auth } : {}), ...headers }, body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let json: any = null; try { json = text ? JSON.parse(text) : null; } catch { /* not json */ }
  return { status: r.status, json, text };
}
const device = (name: string) => ({ name, platform: "web", publicKey: (generateKeyPairSync("ed25519").publicKey.export({ format: "jwk" }) as { x: string }).x });
const PASSWORD = `relay-proof-${randomBytes(6).toString("hex")}`;
async function person(tag: string) {
  const email = `relay-proof-${Date.now()}-${tag}@example.com`;
  const r = await api("POST", "/v1/auth/signup", { email, password: PASSWORD, name: `Relay proof ${tag}`, device: device(`${tag} laptop`), ageConfirmed: true });
  if (r.status !== 201) throw new Error(`signup ${r.status} ${r.text}`);
  return { email, userId: r.json.user.id as string, deviceId: r.json.device.id as string, bearer: `Bearer ${r.json.accessToken}` };
}
async function secondDevice(p: { email: string }) {
  const r = await api("POST", "/v1/auth/login", { email: p.email, password: PASSWORD, device: device("phone browser") });
  if (r.status !== 200) throw new Error(`login ${r.status} ${r.text}`);
  return { deviceId: r.json.device.id as string, bearer: `Bearer ${r.json.accessToken}` };
}
async function instanceStatus(bearer: string) { return (await api("GET", "/v1/instance", undefined, bearer)).json?.status as string; }
async function waitStatus(bearer: string, want: string[], ms: number) {
  const end = Date.now() + ms;
  let s = "";
  while (Date.now() < end) { s = await instanceStatus(bearer); if (want.includes(s)) return s; await sleep(500); }
  return s;
}
async function putToSleep(bearer: string) {
  await waitStatus(bearer, ["running", "asleep", "error"], 120_000); // let the signup's provisioning settle first
  await api("POST", "/v1/instance/sleep", { force: true }, bearer);
  return waitStatus(bearer, ["asleep"], 60_000);
}

class Sock {
  frames: any[] = []; ws!: WebSocket; onFrame: (f: any) => void = () => {};
  constructor(public name: string) {}
  open(bearer: string) {
    return new Promise<void>((res, rej) => {
      this.ws = new WebSocket(`${EDGE_WS}/v1/connect`, ["bearer", bearer.slice(7)]);
      this.ws.on("message", (d) => { const f = JSON.parse(d.toString()); this.frames.push(f); this.onFrame(f); });
      this.ws.on("open", () => res()); this.ws.on("error", rej);
    });
  }
  of(kind: string) { return this.frames.filter((f) => f.ch === "events" && f.kind === kind); }
  async waitFor(pred: (f: any) => boolean, ms = 3000) { const end = Date.now() + ms; while (Date.now() < end) { const f = this.frames.find(pred); if (f) return f; await sleep(5); } throw new Error(`${this.name}: timed out`); }
}

async function edgePid() { return execFileSync("lsof", ["-nP", `-iTCP:${18081 + 1000 * SLOT}`, "-sTCP:LISTEN", "-t"]).toString().trim().split("\n")[0]!; }
function cpuSeconds(pid: string) { const t = execFileSync("ps", ["-o", "time=", "-p", pid]).toString().trim(); const [m, s] = t.split(":"); return Number(m) * 60 + Number(s); }
async function cmdstats() {
  const info = await redis.info("commandstats");
  const out: Record<string, number> = {};
  for (const m of info.matchAll(/cmdstat_([a-z|]+):calls=(\d+)/g)) out[m[1]!] = Number(m[2]);
  return out;
}
const delta = (a: Record<string, number>, b: Record<string, number>) => Object.fromEntries(Object.keys(b).map((k) => [k, b[k]! - (a[k] ?? 0)]).filter(([, v]) => (v as number) > 0));
async function edgeMetrics() {
  const t = await fetch(`${EDGE}/metrics`, { headers: { authorization: `Bearer ${edgeEnv.EDGE_SHARED_SECRET}` } }).then((r) => r.text());
  const out: Record<string, number> = {};
  for (const m of t.matchAll(/^(edge_[a-z_]+(?:\{[^}]*\})?) (\d+)/gm)) out[m[1]!] = Number(m[2]);
  return out;
}

// ---------------- fake Expo push endpoint ----------------
const expo: any[] = [];
const expoServer = http.createServer(async (req, res) => {
  let raw = ""; for await (const c of req) raw += c;
  const msgs = JSON.parse(raw || "[]") as any[];
  expo.push(...msgs.map((m) => ({ ...m, receivedAt: Date.now() })));
  res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data: msgs.map(() => ({ status: "ok", id: randomBytes(4).toString("hex") })) }));
});
await new Promise<void>((r) => expoServer.listen(EXPO_PORT, "127.0.0.1", () => r()));

const cleanup: Array<() => unknown> = [];
try {
  // ---------------- people, sockets, A's tunnel ----------------
  const t0 = Date.now();
  const [A, B] = await Promise.all([person("a"), person("b")]);
  const A2 = await secondDevice(A);
  const [sa, sb] = await Promise.all([putToSleep(A.bearer), putToSleep(B.bearer)]);
  ev.setup = { ms: Date.now() - t0, statusA: sa, statusB: sb };
  const TOKEN = `relay-proof-${randomBytes(24).toString("hex")}`;
  sql(`update instances set token_hash='${createHash("sha256").update(TOKEN).digest("hex")}' where user_id='${A.userId}'`);

  const a1 = new Sock("A/laptop"), a2 = new Sock("A/phone"), b1 = new Sock("B/laptop");
  await Promise.all([a1.open(A.bearer), a2.open(A2.bearer), b1.open(B.bearer)]);
  cleanup.push(() => { a1.ws.close(); a2.ws.close(); b1.ws.close(); });
  await Promise.all([a1, a2, b1].map((s) => s.waitFor((f) => f.ch === "presence" && f.kind === "instance")));

  const tunnel = new WebSocket(`${EDGE_WS}/v1/tunnel`, { headers: { authorization: `Instance ${TOKEN}` } });
  await new Promise<void>((res, rej) => { tunnel.on("open", () => res()); tunnel.on("error", rej); });
  tunnel.on("message", (d) => { const f = JSON.parse(d.toString()); if (f.t === "ping") tunnel.send(JSON.stringify({ t: "pong" })); if (f.t === "req") { const b = Buffer.from(JSON.stringify({ asks: [] })).toString("base64"); tunnel.send(JSON.stringify({ t: "res", id: f.id, status: 200, headers: { "content-type": "application/json" } })); tunnel.send(JSON.stringify({ t: "data", id: f.id, b64: b })); tunnel.send(JSON.stringify({ t: "end", id: f.id })); } });
  cleanup.push(() => tunnel.close());
  await a1.waitFor((f) => f.ch === "presence" && f.body?.status === "running", 5000);

  // ---------------- 1. swarm.event: latency, isolation, Redis ops ----------------
  const sentAt = new Map<number, number>();
  const lat: Record<string, number[]> = { a1: [], a2: [] };
  const hook = (s: Sock, key: string) => { s.onFrame = (f) => { if (f.kind === "swarm.event" && typeof f.body?.event?.seq === "number" && sentAt.has(f.body.event.seq)) lat[key]!.push(performance.now() - sentAt.get(f.body.event.seq)!); }; };
  hook(a1, "a1"); hook(a2, "a2");
  const frame = (seq: number) => JSON.stringify({ t: "event", kind: "swarm.event", body: { sessionId: "api_proof", event: { type: "subagent.tool", swarm_run_id: "sw_proof", member_id: "m_2", parent_id: "m_1", depth: 2, tool_name: "terminal", preview: "tail -n 50 build.log", seq } } });
  const N1 = 200;
  const cs0 = await cmdstats();
  for (let i = 0; i < N1; i++) { sentAt.set(i, performance.now()); tunnel.send(frame(i)); await sleep(25); } // 40/s, under the 50/s bucket
  await sleep(300);
  const cs1 = await cmdstats();
  const sample = a1.of("swarm.event")[0];
  check("swarm.event reaches both sockets of A", lat.a1!.length === N1 && lat.a2!.length === N1, { a1: lat.a1!.length, a2: lat.a2!.length, sent: N1 });
  check("frame body arrives as sent", sample?.body?.sessionId === "api_proof" && sample?.body?.event?.member_id === "m_2", sample);
  check("never reaches another person (B)", b1.of("swarm.event").length === 0, { b: b1.of("swarm.event").length });
  check("latency frame → socket p95 < 300 ms", (pct([...lat.a1!, ...lat.a2!], 0.95) ?? 1e9) < 300);
  ev.latencyMs = { a1: stats(lat.a1!), a2: stats(lat.a2!), all: stats([...lat.a1!, ...lat.a2!]) };
  const d1 = delta(cs0, cs1);
  ev.redis = { window: `${N1} events over ${(N1 * 25) / 1000}s`, commandsDelta: d1, publishPerEvent: +((d1.publish ?? 0) / N1).toFixed(3), note: "commandsDelta includes the stack's own background traffic in the same window (control jobs, presence beats)" };

  // Drops on the live edge: an oversized frame and a non-swarm type
  const m0 = await edgeMetrics();
  tunnel.send(JSON.stringify({ t: "event", kind: "swarm.event", body: { sessionId: "api_proof", event: { type: "subagent.text", delta: "x".repeat(40_000) } } }));
  tunnel.send(JSON.stringify({ t: "event", kind: "swarm.event", body: { sessionId: "api_proof", event: { type: "session.activity" } } }));
  tunnel.send(JSON.stringify({ t: "event", kind: "session.deleted", body: { sessionId: "api_proof" } }));
  await sleep(200);
  const m1 = await edgeMetrics();
  const dropped = (r: string) => (m1[`edge_tunnel_events_dropped_total{reason="${r}"}`] ?? 0) - (m0[`edge_tunnel_events_dropped_total{reason="${r}"}`] ?? 0);
  check("live edge drops oversized / wrong type / wrong kind", dropped("too_large") === 1 && dropped("invalid") === 1 && dropped("kind") === 1, { too_large: dropped("too_large"), invalid: dropped("invalid"), kind: dropped("kind") });

  // CPU per 1k events (edge process, live; 45/s so the bucket never drops)
  const pid = await edgePid();
  const N2 = 1000;
  lat.a1 = []; lat.a2 = [];
  const cpu0 = cpuSeconds(pid), w0 = performance.now(), cs2 = await cmdstats();
  for (let i = 0; i < N2; i++) { const seq = 10_000 + i; sentAt.set(seq, performance.now()); tunnel.send(frame(seq)); await sleep(22); }
  await sleep(500);
  const cpu1 = cpuSeconds(pid), wall = (performance.now() - w0) / 1000, cs3 = await cmdstats();
  // Idle baseline: the same edge process over the same wall time with no events.
  const cpuIdle0 = cpuSeconds(pid); await sleep(Math.round(wall * 1000)); const cpuIdle1 = cpuSeconds(pid);
  ev.cpu = { events: N2, wallS: +wall.toFixed(1), edgeCpuS: +(cpu1 - cpu0).toFixed(2), idleBaselineCpuS: +(cpuIdle1 - cpuIdle0).toFixed(2),
    perThousandEventsMs: Math.round(((cpu1 - cpu0) - (cpuIdle1 - cpuIdle0)) * 1000), sockets: 2, note: "ps time resolution 10 ms; edge = tsx watch child node process" };
  ev.latencyAt45PerS = stats([...lat.a1!, ...lat.a2!]);
  const d3 = delta(cs2, cs3);
  ev.redis1k = { commandsDelta: d3, publishPerEvent: +((d3.publish ?? 0) / N2).toFixed(3) };
  check("1k events: all delivered to both sockets", lat.a1!.length === N2 && lat.a2!.length === N2, { a1: lat.a1!.length, a2: lat.a2!.length });

  // ---------------- 2. control: swarm_ask / swarm_ask_done + push ----------------
  const reg = await api("POST", `/v1/devices/${A.deviceId}/push-token`, { token: `ExponentPushToken[relayproof${randomBytes(5).toString("hex")}]`, provider: "expo" }, A.bearer);
  check("A's laptop registers an Expo push token", reg.status === 204, reg.status);
  const inst = `Instance ${TOKEN}`;
  const ask = (requestId: string, sessionId = "api_proof") => ({ sessionId, ask: { session_id: sessionId, request_id: requestId, kind: "approval", swarm_run_id: "sw_proof", member_id: "m_2",
    path: [{ member_id: "m_1", goal: "Fix the release" }, { member_id: "m_2", goal: "Check the build logs" }], goal: "Check the build logs", what: "Run a shell command", command: "tail -n 50 build.log", at: Math.floor(Date.now() / 1000) } });
  const tAsk = performance.now();
  const r1 = await api("POST", "/internal/instance/events", { kind: "swarm_ask", body: ask("req_proof_1") }, inst);
  const [fa1, fa2] = await Promise.all([a1.waitFor((f) => f.kind === "swarm.ask"), a2.waitFor((f) => f.kind === "swarm.ask")]);
  const askMs = performance.now() - tAsk;
  check("swarm_ask → swarm.ask on both sockets of A", r1.status === 200 && fa1.body.ask.request_id === "req_proof_1" && fa2.body.ask.request_id === "req_proof_1", { status: r1.status, reply: r1.json, ms: +askMs.toFixed(1) });
  await sleep(1500);
  check("exactly one helper_input push", expo.length === 1 && expo[0].data?.kind === "helper_input", expo.map((m) => ({ title: m.title, body: m.body, priority: m.priority, channelId: m.channelId, data: m.data })));
  await api("POST", "/internal/instance/events", { kind: "swarm_ask", body: ask("req_proof_1") }, inst);
  await sleep(1000);
  check("a repeated ask is re-published but not pushed again", expo.length === 1 && a1.of("swarm.ask").length === 2, { pushes: expo.length, asksOnA1: a1.of("swarm.ask").length });
  const tDone = performance.now();
  const rd = await api("POST", "/internal/instance/events", { kind: "swarm_ask_done", body: { sessionId: "api_proof", requestId: "req_proof_1", outcome: "allowed", choice: "once", via: "user" } }, inst);
  const [fd1, fd2] = await Promise.all([a1.waitFor((f) => f.kind === "swarm.ask.done"), a2.waitFor((f) => f.kind === "swarm.ask.done")]);
  check("swarm_ask_done → swarm.ask.done on both sockets", rd.status === 200 && fd1.body.requestId === "req_proof_1" && fd2.body.outcome === "allowed", { ms: +(performance.now() - tDone).toFixed(1), body: fd1.body });
  const late = await api("POST", "/internal/instance/events", { kind: "swarm_ask", body: ask("req_proof_1") }, inst);
  await sleep(300);
  check("a late copy of a settled ask is not re-published", late.json?.settled === true && a1.of("swarm.ask").length === 2, late.json);
  check("B never got any swarm.ask / swarm.ask.done", b1.of("swarm.ask").length + b1.of("swarm.ask.done").length === 0);
  // The chat on screen: no push
  a1.ws.send(JSON.stringify({ ch: "presence", kind: "foreground", body: { foreground: true, viewing: "api_view" } }));
  await sleep(500);
  await api("POST", "/internal/instance/events", { kind: "swarm_ask", body: ask("req_proof_2", "api_view") }, inst);
  await a2.waitFor((f) => f.kind === "swarm.ask" && f.body.ask.request_id === "req_proof_2");
  await sleep(1500);
  check("no push while that chat is on screen", expo.length === 1, { pushes: expo.length });
  ev.push = expo;

  // ---------------- 3. x-hermes-no-wake ----------------
  const metricsBefore = await edgeMetrics();
  const tnw = performance.now();
  const nw = await api("GET", "/u/hermes-cloud/swarm/asks", undefined, B.bearer, EDGE, { "x-hermes-no-wake": "1" });
  const nwMs = performance.now() - tnw;
  check("no-wake on a sleeping instance: 503 asleep", nw.status === 503 && nw.json?.ok === false && nw.json?.error?.code === "asleep", { status: nw.status, body: nw.json, ms: +nwMs.toFixed(1) });
  await sleep(3000);
  const metricsAfter = await edgeMetrics();
  const stB = await instanceStatus(B.bearer);
  check("…and it was not woken", stB === "asleep" && (metricsAfter.edge_wakes_total ?? 0) === (metricsBefore.edge_wakes_total ?? 0), { status: stB, wakes: (metricsAfter.edge_wakes_total ?? 0) - (metricsBefore.edge_wakes_total ?? 0) });
  const awake = await api("GET", "/u/hermes-cloud/swarm/asks", undefined, A.bearer, EDGE, { "x-hermes-no-wake": "1" });
  check("no-wake on an awake instance is forwarded as usual", awake.status === 200 && Array.isArray(awake.json?.asks), { status: awake.status });
  const ctl = new AbortController();
  const wakeReq = fetch(`${EDGE}/u/hermes-cloud/swarm/asks`, { headers: { authorization: B.bearer }, signal: ctl.signal }).catch(() => null);
  await sleep(1500);
  const stB2 = await instanceStatus(B.bearer);
  const mWake = await edgeMetrics();
  check("without the header a sleeping instance still wakes", (mWake.edge_wakes_total ?? 0) > (metricsAfter.edge_wakes_total ?? 0) && stB2 !== "asleep", { status: stB2 });
  ctl.abort(); await wakeReq;
  ev.noWake = { ms: +nwMs.toFixed(1) };

  // ---------------- cleanup: accounts (local) ----------------
  for (const s of [a1, a2, b1]) s.ws.close();
  tunnel.close();
  await sleep(300);
  await putToSleep(B.bearer).catch(() => null);
  for (const p of [A, B]) {
    const d = await api("DELETE", "/v1/me", { email: p.email, password: PASSWORD }, p.bearer);
    check(`delete throwaway account ${p.email.split("-").pop()}`, d.status === 204 || d.status === 200, d.status);
  }
} catch (e) {
  check("script error", false, String((e as Error).stack ?? e));
} finally {
  for (const c of cleanup) { try { await c(); } catch { /* closed */ } }
  expoServer.close(); redis.disconnect();
  const failed = ((ev.checks as Array<{ ok: boolean }>) ?? []).filter((c) => !c.ok).length;
  ev.summary = { checks: (ev.checks as unknown[])?.length ?? 0, failed };
  if (OUT) { mkdirSync(dirname(OUT), { recursive: true }); writeFileSync(OUT, JSON.stringify(ev, null, 2)); }
  console.log(JSON.stringify({ latencyMs: ev.latencyMs, latencyAt45PerS: ev.latencyAt45PerS, redis: ev.redis, redis1k: ev.redis1k, cpu: ev.cpu, summary: ev.summary }, null, 2));
  process.exit(failed ? 1 : 0);
}
