// Load smoke: 100 concurrent client WebSockets + 100 concurrent /u/* passthrough requests (half SSE)
// against fake instances, all in-process (fake control, MemoryBus). Also one cold wake.
// Usage: pnpm --filter @hermes/edge bench [-- --out ../../evidence/W4.x/bench.json]
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { Client, FakeInstance, fakeControl, startEdge, token } from "../test/helpers.ts";

const USERS = 10, SOCKETS = 100, REQUESTS = 100;
const outIdx = process.argv.indexOf("--out");
const out = outIdx > 0 ? process.argv[outIdx + 1] : null;

const pct = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s.length ? +s[Math.min(s.length - 1, Math.floor(p * s.length))]!.toFixed(1) : 0; };
const summary = (xs: number[]) => ({ n: xs.length, p50: pct(xs, 0.5), p95: pct(xs, 0.95), p99: pct(xs, 0.99), max: pct(xs, 1) });

const control = await fakeControl();
for (let u = 0; u < USERS; u++) control.tokens.set(`tok-${u}`, { userId: `user${u}`, instanceId: `inst${u}` });
control.tokens.set("tok-cold", { userId: "cold", instanceId: "inst-cold" });
const E = await startEdge(control, { userRatePerSec: 1000, userRateBurst: 1000 });

const instances: FakeInstance[] = [];
for (let u = 0; u < USERS; u++) {
  const inst = new FakeInstance((f, i) => {
    if (f.path.includes("/chat/stream")) {
      i.head(f.id, 200, { "content-type": "text/event-stream" });
      let k = 0;
      const t = setInterval(() => {
        i.data(f.id, `event: delta\ndata: {"k":${k}}\n\n`);
        if (++k === 10) { clearInterval(t); i.data(f.id, "event: done\ndata: {}\n\n"); i.end(f.id); }
      }, 5);
    } else {
      i.reply(f.id, 200, { "content-type": "application/json" }, JSON.stringify({ ok: true, path: f.path, pad: "x".repeat(2048) }));
    }
  });
  await inst.connect(E.ws, `tok-${u}`);
  instances.push(inst);
}

// 1) 100 concurrent client sockets (10 devices per user), time to open + first presence frame.
const wsOpen: number[] = [], wsPresence: number[] = [];
const clients = await Promise.all(Array.from({ length: SOCKETS }, async (_, n) => {
  const c = new Client();
  const t0 = performance.now();
  await c.open(`${E.ws}/v1/connect`, ["bearer", await token(`user${n % USERS}`, `dev${n}`)]);
  wsOpen.push(performance.now() - t0);
  await c.waitFor((f) => f.ch === "presence", 5000);
  wsPresence.push(performance.now() - t0);
  return c;
}));

// 2) Fan-out: one event per user reaches all 10 sockets of that user.
const t1 = performance.now();
for (let u = 0; u < USERS; u++) E.bus.publish(`hermes:user:user${u}`, JSON.stringify({ ch: "events", kind: "run_done", body: { u } }));
await Promise.all(clients.map((c) => c.waitFor((f) => f.ch === "events", 5000)));
const fanoutMs = performance.now() - t1;

// 3) 100 concurrent passthrough requests: 50 JSON, 50 SSE (10 events each).
const reqLat: number[] = [], sseFirst: number[] = [], sseTotal: number[] = [];
let ok = 0, failed = 0;
const toks = await Promise.all(Array.from({ length: USERS }, (_, u) => token(`user${u}`, `dev${u}`)));
const tReq = performance.now();
await Promise.all(Array.from({ length: REQUESTS }, async (_, n) => {
  const auth = { authorization: `Bearer ${toks[n % USERS]}` };
  const t0 = performance.now();
  try {
    if (n % 2 === 0) {
      const r = await fetch(`${E.http}/u/api/sessions?n=${n}`, { headers: auth });
      await r.json();
      reqLat.push(performance.now() - t0);
      r.status === 200 ? ok++ : failed++;
    } else {
      const r = await fetch(`${E.http}/u/api/sessions/s${n}/chat/stream`, { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: "{\"message\":\"hi\"}" });
      const reader = r.body!.getReader();
      let first = true, text = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (first) { sseFirst.push(performance.now() - t0); first = false; }
        text += new TextDecoder().decode(value);
      }
      sseTotal.push(performance.now() - t0);
      r.status === 200 && text.includes("event: done") ? ok++ : failed++;
    }
  } catch { failed++; }
}));
const reqWallMs = performance.now() - tReq;

// 4) Cold wake: no tunnel; the fake instance dials in 250 ms after control's wake.
control.setOnWake((u) => {
  if (u !== "cold") return;
  setTimeout(() => { const i = new FakeInstance(); void i.connect(E.ws, "tok-cold"); instances.push(i); }, 250);
});
const tw = performance.now();
const cold = await fetch(`${E.http}/u/api/sessions`, { headers: { authorization: `Bearer ${await token("cold", "dev-cold")}` } });
const coldMs = performance.now() - tw;
const woke = cold.headers.get("x-hermes-woke");
await cold.text();

const metrics = await (await fetch(`${E.http}/metrics`)).text();
const result = {
  at: new Date().toISOString(), node: process.version, platform: `${process.platform}/${process.arch}`,
  setup: { users: USERS, sockets: SOCKETS, requests: REQUESTS, mix: "50 JSON (2 KB) + 50 SSE (10 events, 5 ms apart)" },
  ws: { openMs: summary(wsOpen), firstPresenceMs: summary(wsPresence), fanout100SocketsMs: +fanoutMs.toFixed(1) },
  passthrough: { ok, failed, wallMs: +reqWallMs.toFixed(1), jsonMs: summary(reqLat), sseFirstChunkMs: summary(sseFirst), sseTotalMs: summary(sseTotal) },
  coldWake: { status: cold.status, totalMs: +coldMs.toFixed(1), xHermesWoke: woke ? Number(woke) : null, simulatedBootMs: 250 },
  edgeMetrics: Object.fromEntries(metrics.split("\n").filter((l) => l && !l.startsWith("#")).map((l) => l.split(" ") as [string, string]).map(([k, v]) => [k, Number(v)])),
};
console.log(JSON.stringify(result, null, 2));
if (out) { mkdirSync(dirname(out), { recursive: true }); writeFileSync(out, JSON.stringify(result, null, 2) + "\n"); }

for (const c of clients) c.close();
for (const i of instances) i.close();
await E.edge.close();
await control.close();
if (failed > 0 || cold.status !== 200) { console.error("SMOKE FAILED"); process.exit(1); }
process.exit(0);
