// On-device runner (routes/runner.ts, docs/perf/on-device-offload.md): claim, checkpoints, tunnel lease, takeover, import.
import http from "node:http";
import type { AddressInfo } from "node:net";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { instances } from "../src/db/schema";
import { REVOCATIONS_CHANNEL } from "../src/lib/events";
import { edgeHeaders, instanceToken, instHeaders, json, listen, makeApp, newKey, signup, type TestApp } from "./helpers";

let t: TestApp;
// A stand-in for the per-worker files service: echoes the body and the credential it was called with.
const filesSeen: Array<{ auth: string | undefined; body: string }> = [];
const files = http.createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on("data", (c: Buffer) => chunks.push(c));
  req.on("end", () => {
    filesSeen.push({ auth: req.headers.authorization, body: Buffer.concat(chunks).toString() });
    // "SLOW": the first chunk of a long reply, then nothing (a client that goes away mid-reply).
    if (Buffer.concat(chunks).toString() === "SLOW") { res.writeHead(200, { "content-type": "application/x-tar" }); res.write("first"); return; }
    res.writeHead(200, { "content-type": "application/x-tar" }).end("out:" + Buffer.concat(chunks).toString());
  });
});
beforeAll(async () => {
  await new Promise<void>((r) => files.listen(0, "127.0.0.1", r));
  t = await makeApp({
    env: { HERMES_FILES_URL: `http://127.0.0.1:${(files.address() as AddressInfo).port}`, MODEL_PROXY_URL: "http://litellm.internal:4000", HERMES_MODEL_PROXY_URL: "https://models.test", LITELLM_MASTER_KEY: "sk-master-test" },
    fetch: (url) => (url.endsWith("/key/generate") ? json(200, { key: "sk-virtual-runner" }) : json(404, {})),
  });
});
afterAll(async () => { await t?.close(); files.close(); });

type Owner = Awaited<ReturnType<typeof signup>>;
async function pair(owner: Owner) {
  const key = newKey();
  const { code, pairingId } = (await t.app.inject({ method: "POST", url: "/v1/nodes/pair/start", payload: { name: "My Mac", os: "macos", publicKey: key.publicKey } })).json();
  await t.app.inject({ method: "POST", url: "/v1/nodes/pair/approve", headers: owner.headers, payload: { code } });
  const p = (await t.app.inject({ method: "POST", url: "/v1/nodes/pair/poll", payload: { pairingId } })).json();
  return { deviceId: p.deviceId as string, headers: { authorization: `Bearer ${p.accessToken}` } };
}
const row = async (userId: string) => (await t.ctx.db.select().from(instances).where(eq(instances.userId, userId)))[0]!;
const tunnelAuth = (token: string) => t.app.inject({ method: "POST", url: "/internal/edge/tunnel-auth", headers: edgeHeaders, payload: { token } });
const tunnel = (userId: string, instanceId: string, connected: boolean) =>
  t.app.inject({ method: "POST", url: "/internal/edge/tunnel", headers: edgeHeaders, payload: { userId, instanceId, connected } });
const gz = (s: string) => Buffer.from(s);

describe("on-device runner", () => {
  it("moves the instance to the computer and back, fenced by gen", async () => {
    const owner = await signup(t);
    const uid = owner.auth.user.id;
    const node = await pair(owner);

    // A phone token cannot claim; only a paired computer.
    expect((await t.app.inject({ method: "POST", url: "/v1/runner/claim", headers: owner.headers })).statusCode).toBe(403);

    // The container comes up and saves its state on the way down.
    const ctok = instanceToken(t, uid);
    expect((await tunnelAuth(ctok)).statusCode).toBe(200);
    expect((await row(uid)).status).toBe("running");

    // Claim while it runs: control sleeps it; it never uploaded (old image) -> preparing, the container is woken to save.
    let r = await t.app.inject({ method: "POST", url: "/v1/runner/claim", headers: node.headers });
    expect(r.statusCode).toBe(409);
    expect(r.json().error.code).toBe("runner_preparing");
    // The container (woken again) uploads its checkpoint during the drain.
    for (let i = 0; i < 50 && (await row(uid)).status === "asleep"; i++) await new Promise((res) => setTimeout(res, 100));
    // The wake runs in the background and rotates the instance token when it provisions: retry until it settles.
    let ctok2 = "";
    let up = { statusCode: 0 } as { statusCode: number };
    for (let i = 0; i < 50 && up.statusCode !== 200; i++) {
      if (i) await new Promise((res) => setTimeout(res, 200));
      ctok2 = instanceToken(t, uid);
      await tunnelAuth(ctok2);
      up = await t.app.inject({ method: "PUT", url: "/internal/instance/runner/checkpoint", headers: { ...instHeaders(ctok2), "content-type": "application/octet-stream" }, payload: gz("cloud-state") });
    }
    expect(up.statusCode).toBe(200);

    r = await t.app.inject({ method: "POST", url: "/v1/runner/claim", headers: node.headers });
    expect(r.statusCode).toBe(200);
    const claim = r.json();
    expect(claim.gen).toBe(1);
    expect(claim.env.HERMES_INSTANCE_TOKEN).toBe(claim.token);
    expect(claim.env.HERMES_MODEL_KEY).toBe("sk-virtual-runner");
    expect(claim.env.HERMES_FILES_URL).toMatch(/\/v1\/runner\/files$/);   // through control (the worker files service is not on the computer)
    expect(claim.checkpoint.by).toBe("cloud");
    expect((await row(uid)).status).toBe("asleep");
    const ck = await t.app.inject({ method: "GET", url: "/v1/runner/checkpoint", headers: node.headers });
    expect(ck.statusCode).toBe(200);
    expect(ck.rawPayload.toString()).toBe("cloud-state");

    // The computer's tunnel: accepted with the runner token, told apart by its instance id; clients see running.
    const ta = await tunnelAuth(claim.token);
    expect(ta.statusCode).toBe(200);
    const runnerInstance = ta.json().instanceId as string;
    expect(runnerInstance.startsWith("runner:")).toBe(true);
    expect((await tunnel(uid, runnerInstance, true)).json().status).toBe("running");
    // The old container token is dead (asleep) and cannot take the tunnel back.
    expect((await tunnelAuth(ctok2)).statusCode).toBe(401);
    // The runner token works on instance routes (settings, activity...).
    expect((await t.app.inject({ method: "GET", url: "/internal/instance/settings", headers: instHeaders(claim.token) })).statusCode).toBe(200);
    // ...but not on the container-only checkpoint route.
    expect((await t.app.inject({ method: "GET", url: "/internal/instance/runner/checkpoint", headers: instHeaders(claim.token) })).statusCode).toBe(403);

    // Wakes are no-ops while the computer is connected (no container start).
    const started = t.driver.services.size;
    expect((await t.app.inject({ method: "POST", url: "/internal/edge/wake", headers: edgeHeaders, payload: { userId: uid } })).json().status).toBe("running");
    expect((await row(uid)).status).toBe("asleep");
    expect(t.driver.services.size).toBe(started);

    // Device checkpoints: right gen only.
    const put = (gen: number, body: string) => t.app.inject({ method: "PUT", url: `/v1/runner/checkpoint?gen=${gen}`, headers: { ...node.headers, "content-type": "application/octet-stream" }, payload: gz(body) });
    expect((await put(0, "stale")).statusCode).toBe(409);
    expect((await put(1, "device-state-node")).statusCode).toBe(200);
    // The computer's sidecar uses the instance route with its runner token.
    expect((await t.app.inject({ method: "PUT", url: "/internal/instance/runner/checkpoint", headers: { ...instHeaders(claim.token), "content-type": "application/octet-stream" }, payload: gz("device-state") })).json().gen).toBe(1);
    expect((await row(uid)).runnerCkptPending).toBe(true);

    // The computer drops: within the grace a wake waits; after it the cloud takes over and imports.
    await tunnel(uid, runnerInstance, false);
    expect((await t.app.inject({ method: "POST", url: "/internal/edge/wake", headers: edgeHeaders, payload: { userId: uid } })).json().status).toBe("waking");
    t.clock.advance(20_000);
    await t.app.inject({ method: "POST", url: "/internal/edge/wake", headers: edgeHeaders, payload: { userId: uid } });
    const after = await row(uid);
    expect(after.runnerKind).toBe("cloud");
    expect(after.runnerGen).toBe(2);
    expect(["waking", "running"]).toContain(after.status);
    const svc = [...t.driver.services.values()].find((s) => s.spec.userId === uid)!;
    expect(svc.env.HERMES_STATE_IMPORT).toBe("1");
    // The superseded computer: tunnel refused, heartbeat 409, its checkpoint refused.
    expect((await tunnelAuth(claim.token)).statusCode).toBe(401);
    expect((await t.app.inject({ method: "POST", url: "/v1/runner/heartbeat", headers: node.headers, payload: { gen: 1 } })).statusCode).toBe(409);
    expect((await put(1, "late")).statusCode).toBe(409);
    // The container imports at boot, then connects: pending cleared.
    const ctok3 = instanceToken(t, uid);
    const imp = await t.app.inject({ method: "GET", url: "/internal/instance/runner/checkpoint", headers: instHeaders(ctok3) });
    expect(imp.statusCode).toBe(200);
    expect(imp.rawPayload.toString()).toBe("device-state");
    await tunnelAuth(ctok3);
    expect((await row(uid)).runnerCkptPending).toBe(false);
  });

  it("release hands back at once and resume wakes the cloud", async () => {
    const owner = await signup(t);
    const uid = owner.auth.user.id;
    const node = await pair(owner);
    // Never-started account: nothing to save, the claim goes straight through.
    await t.ctx.db.update(instances).set({ status: "asleep", wokeAt: null }).where(eq(instances.userId, uid));
    const claim = (await t.app.inject({ method: "POST", url: "/v1/runner/claim", headers: node.headers })).json();
    expect(claim.checkpoint).toBeNull();
    const rel = await t.app.inject({ method: "POST", url: "/v1/runner/release", headers: node.headers, payload: { gen: claim.gen, resume: true } });
    expect(rel.json().kind).toBe("cloud");
    await t.ctx.orchestrator.idle();
    expect((await row(uid)).runnerGen).toBe(claim.gen + 1);
  });

  it("heartbeats keep a claimed computer's lease while its tunnel warms up; takeover kicks its tunnel", async () => {
    const owner = await signup(t);
    const uid = owner.auth.user.id;
    const node = await pair(owner);
    await t.ctx.db.update(instances).set({ status: "asleep", wokeAt: null }).where(eq(instances.userId, uid));
    const claim = (await t.app.inject({ method: "POST", url: "/v1/runner/claim", headers: node.headers })).json();
    const ta = (await tunnelAuth(claim.token)).json();
    expect(ta).toMatchObject({ userId: uid, deviceId: node.deviceId, gen: claim.gen });
    const wake = () => t.app.inject({ method: "POST", url: "/internal/edge/wake", headers: edgeHeaders, payload: { userId: uid } });
    // The tunnel is not up yet (the device warms up for ~17 s); it heartbeats meanwhile.
    t.clock.advance(10_000);
    expect((await t.app.inject({ method: "POST", url: "/v1/runner/heartbeat", headers: node.headers, payload: { gen: claim.gen } })).statusCode).toBe(200);
    t.clock.advance(10_000);   // +20 s after the claim, 10 s after the heartbeat: still its lease
    expect((await wake()).json().status).toBe("waking");
    expect((await row(uid)).runnerKind).toBe("device");
    t.clock.advance(20_000);   // +40 s: 30 s after the heartbeat (the node's cadence), its next one not due yet
    expect((await wake()).json().status).toBe("waking");
    expect((await row(uid)).runnerKind).toBe("device");
    // Silence past the heartbeat lease and the claim's 90 s start-up lease (+100 s): the cloud takes over, and every edge is told to drop runner tunnels below the new gen.
    const bus = await listen([REVOCATIONS_CHANNEL]);
    try {
      t.clock.advance(60_000);
      await wake();
      const after = await row(uid);
      expect(after.runnerKind).toBe("cloud");
      await bus.waitFor((m) => m.message === `runner:${uid}:${after.runnerGen}`);
    } finally { bus.close(); }
  });

  it("a fresh claim holds its lease through start-up: queue, prewarm and UI wakes do not take it back", async () => {
    const owner = await signup(t);
    const uid = owner.auth.user.id;
    const node = await pair(owner);
    // In line (a refused wake earlier) when the computer claims.
    await t.ctx.db.update(instances).set({ status: "asleep", wokeAt: null, queuedAt: new Date(t.clock.now()), queueSeenAt: new Date(t.clock.now()) }).where(eq(instances.userId, uid));
    const claim = (await t.app.inject({ method: "POST", url: "/v1/runner/claim", headers: node.headers })).json();
    let r = await row(uid);
    expect(r.queuedAt).toBeNull();
    expect(r.queueSeenAt).toBeNull();
    // A stale tunnel's down report (an older tunnel of this computer closing after the claim) does not cut the lease short.
    await tunnel(uid, `runner:${r.id}`, false);
    expect((await row(uid)).runnerSeenAt!.getTime()).toBeGreaterThan(t.clock.now());
    // The node imports, boots and spawns before its first heartbeat: wakes at +20 s and +60 s leave the runner alone.
    for (const step of [20_000, 40_000]) {
      t.clock.advance(step);
      for (const actor of ["system:queue", "system:prewarm-foreground", `device:web`, "system:runner-lost"]) {
        expect((await t.ctx.orchestrator.wake(uid, actor)).status).toBe("waking");
      }
      await t.ctx.orchestrator.admitQueued();
      r = await row(uid);
      expect(r.runnerKind).toBe("device");
      expect(r.runnerGen).toBe(claim.gen);
    }
    // A stale queue entry on a device-held row is dropped by admitQueued instead of waking (taking) it.
    await t.ctx.db.update(instances).set({ queuedAt: new Date(t.clock.now()), queueSeenAt: new Date(t.clock.now()) }).where(eq(instances.userId, uid));
    await t.ctx.orchestrator.admitQueued();
    r = await row(uid);
    expect(r.queuedAt).toBeNull();
    expect(r.runnerGen).toBe(claim.gen);
    // Never heartbeating, never connecting: past the claim lease (90 s) the cloud takes over.
    t.clock.advance(35_000);
    await t.ctx.orchestrator.wake(uid, "device:web");
    expect((await row(uid)).runnerKind).toBe("cloud");
  });

  it("heartbeats stop extending the lease when the tunnel never comes up (the cloud answers instead of nobody)", async () => {
    const owner = await signup(t);
    const uid = owner.auth.user.id;
    const node = await pair(owner);
    await t.ctx.db.update(instances).set({ status: "asleep", wokeAt: null }).where(eq(instances.userId, uid));
    const claim = (await t.app.inject({ method: "POST", url: "/v1/runner/claim", headers: node.headers })).json();
    const beat = () => t.app.inject({ method: "POST", url: "/v1/runner/heartbeat", headers: node.headers, payload: { gen: claim.gen } });
    const wake = () => t.app.inject({ method: "POST", url: "/internal/edge/wake", headers: edgeHeaders, payload: { userId: uid } });
    // Heartbeats every 30 s for over 3 minutes with no tunnel: each keeps the lease while the warm-up is plausible...
    for (let i = 0; i < 7; i++) { t.clock.advance(30_000); expect((await beat()).statusCode).toBe(200); }
    // ...then they no longer do: 20 s after the last one (past RUNNER_GRACE_MS) a wake hands the instance to the cloud.
    t.clock.advance(20_000);
    await wake();
    expect((await row(uid)).runnerKind).toBe("cloud");
    expect((await beat()).statusCode).toBe(409);
  });

  it("a plain release pre-wakes the cloud for a person who is around; a handoff release does not", async () => {
    const owner = await signup(t);
    const uid = owner.auth.user.id;
    const node = await pair(owner);
    for (const [reason, woken] of [["handoff", false], ["quit", true]] as const) {
      await t.ctx.db.update(instances).set({ status: "asleep", wokeAt: null, lastForegroundAt: new Date(t.clock.now()) }).where(eq(instances.userId, uid));
      const claim = (await t.app.inject({ method: "POST", url: "/v1/runner/claim", headers: node.headers })).json();
      const bus = await listen([REVOCATIONS_CHANNEL]);
      try {
        const rel = await t.app.inject({ method: "POST", url: "/v1/runner/release", headers: node.headers, payload: { gen: claim.gen, reason } });
        expect(rel.json().kind).toBe("cloud");
        await bus.waitFor((m) => m.message === `runner:${uid}:${claim.gen + 1}`);
      } finally { bus.close(); }
      for (let i = 0; i < 50 && woken && (await row(uid)).status === "asleep"; i++) await new Promise((res) => setTimeout(res, 20));
      await t.ctx.orchestrator.idle();
      expect((await row(uid)).status === "asleep").toBe(!woken);
    }
  });

  it("a wake during the claim's drain does not wake the cloud again: the computer becomes the runner", async () => {
    const owner = await signup(t);
    const uid = owner.auth.user.id;
    const node = await pair(owner);
    const ctok = instanceToken(t, uid);
    await tunnelAuth(ctok);
    expect((await t.app.inject({ method: "PUT", url: "/internal/instance/runner/checkpoint", headers: { ...instHeaders(ctok), "content-type": "application/octet-stream" }, payload: gz("cloud-state") })).statusCode).toBe(200);
    // The container takes a moment to stop (its agent flushes).
    const orig = t.driver.status.bind(t.driver);
    let stopping = true;
    t.driver.status = async (n: string) => (stopping ? { state: "running", node: "fake-worker", image: null } : orig(n));
    try {
      const claiming = t.app.inject({ method: "POST", url: "/v1/runner/claim", headers: node.headers });
      for (let i = 0; i < 100 && (await row(uid)).status !== "draining"; i++) await new Promise((res) => setTimeout(res, 10));
      expect((await row(uid)).status).toBe("draining");
      // The desktop app (UI wake, prewarm) or an edge held request asks for a wake meanwhile.
      await t.ctx.orchestrator.wake(uid, "user");
      stopping = false;
      let r = await claiming;
      // Under load the claim's bounded drain wait (3 s) can run out first: the computer then retries runner_preparing.
      for (let i = 0; i < 20 && r.statusCode === 409 && r.json().error.code === "runner_preparing"; i++) {
        await t.ctx.orchestrator.idle();
        r = await t.app.inject({ method: "POST", url: "/v1/runner/claim", headers: node.headers });
      }
      expect(r.statusCode, r.body).toBe(200);
      const after = await row(uid);
      expect(after.runnerKind).toBe("device");
      expect(after.status).toBe("asleep");
    } finally { t.driver.status = orig; }
  });

  it("a checkpoint upload superseded mid-write does not repoint the checkpoint", async () => {
    const owner = await signup(t);
    const uid = owner.auth.user.id;
    const node = await pair(owner);
    await t.ctx.db.update(instances).set({ status: "asleep", wokeAt: null }).where(eq(instances.userId, uid));
    const claim = (await t.app.inject({ method: "POST", url: "/v1/runner/claim", headers: node.headers })).json();
    const put = (body: string) => t.app.inject({ method: "PUT", url: `/v1/runner/checkpoint?gen=${claim.gen}`, headers: { ...node.headers, "content-type": "application/octet-stream" }, payload: gz(body) });
    expect((await put("first")).statusCode).toBe(200);
    const before = await row(uid);
    // The cloud takes over while the next upload is being stored.
    const orig = t.ctx.blobs.put.bind(t.ctx.blobs);
    let written = "";
    t.ctx.blobs.put = async (...a: Parameters<typeof orig>) => { written = a[0]; const out = await orig(...a); await t.ctx.orchestrator.runnerTakeover(await row(uid), "test"); return out; };
    try {
      const r = await put("late");
      expect(r.statusCode).toBe(409);
      expect(r.json().error.code).toBe("runner_superseded");
    } finally { t.ctx.blobs.put = orig; }
    const after = await row(uid);
    expect(after.runnerCkptKey).toBe(before.runnerCkptKey);
    expect(await t.ctx.blobs.get(before.runnerCkptKey!)).not.toBeNull();
    expect(await t.ctx.blobs.get(written)).toBeNull();
  });

  it("removing the running computer revokes its runner token, tunnel and files access; the cloud takes over", async () => {
    const owner = await signup(t);
    const uid = owner.auth.user.id;
    const node = await pair(owner);
    await t.ctx.db.update(instances).set({ status: "asleep", wokeAt: null }).where(eq(instances.userId, uid));
    const claim = (await t.app.inject({ method: "POST", url: "/v1/runner/claim", headers: node.headers })).json();
    const ta = await tunnelAuth(claim.token);
    expect(ta.statusCode).toBe(200);
    await tunnel(uid, ta.json().instanceId, true);
    expect((await t.app.inject({ method: "GET", url: "/internal/instance/settings", headers: instHeaders(claim.token) })).statusCode).toBe(200);

    expect((await t.app.inject({ method: "DELETE", url: `/v1/devices/${node.deviceId}`, headers: owner.headers })).statusCode).toBeLessThan(300);
    const after = await row(uid);
    expect(after.runnerKind).toBe("cloud");
    expect(after.runnerGen).toBe(claim.gen + 1);
    expect(after.runnerTokenHash).toBeNull();
    expect((await t.app.inject({ method: "GET", url: "/internal/instance/settings", headers: instHeaders(claim.token) })).statusCode).toBe(401);
    expect((await tunnelAuth(claim.token)).statusCode).toBe(401);
    expect((await t.app.inject({ method: "POST", url: "/v1/runner/files/v1/run", headers: { authorization: `Bearer ${claim.env.HERMES_FILES_TOKEN}`, "content-type": "application/x-tar" }, payload: "X" })).statusCode).toBe(409);
    // It was connected: the cloud starts now instead of at the next message (the wake runs in the background).
    for (let i = 0; i < 50 && (await row(uid)).status === "asleep"; i++) await new Promise((res) => setTimeout(res, 20));
    expect(["waking", "running"]).toContain((await row(uid)).status);
  });

  it("the computer's agent reaches the files service through control, only while its gen runs", async () => {
    const owner = await signup(t);
    const uid = owner.auth.user.id;
    const node = await pair(owner);
    // The claim flow is covered above; here the runner is assigned directly.
    const assigned = await t.ctx.orchestrator.runnerAssign(await t.ctx.orchestrator.ensure(uid), node.deviceId, "runner-token-files-test");
    const env = await t.ctx.orchestrator.runnerEnv(assigned, "runner-token-files-test");
    expect(env.HERMES_FILES_URL).toMatch(/\/v1\/runner\/files$/);
    const inst = await row(uid);
    const run = (auth: string) => t.app.inject({ method: "POST", url: "/v1/runner/files/v1/run", headers: { authorization: auth, "content-type": "application/x-tar" }, payload: "TARBYTES" });
    const ok = await run(`Bearer ${env.HERMES_FILES_TOKEN}`);
    expect(ok.statusCode).toBe(200);
    expect(ok.body).toBe("out:TARBYTES");
    expect(filesSeen.at(-1)!.auth).toMatch(new RegExp(`^Bearer v1\\.${inst.id}\\.`));
    expect((await run(`Bearer ${env.HERMES_FILES_TOKEN.split(".").slice(0, 3).join(".")}.${"0".repeat(64)}`)).statusCode).toBe(401);
    expect((await run("Bearer v1.x.y")).statusCode).toBe(401);
    // A client that goes away mid-reply releases its slot (2 per instance): later calls are not refused with 429.
    const addr = await t.app.listen({ port: 0, host: "127.0.0.1" });
    for (let i = 0; i < 2; i++) {
      await new Promise<void>((resolve, reject) => {
        const c = http.request(`${addr}/v1/runner/files/v1/run`, { method: "POST", headers: { authorization: `Bearer ${env.HERMES_FILES_TOKEN}`, "content-type": "application/x-tar", "content-length": "4" } }, (res) => {
          res.once("data", () => { c.destroy(); resolve(); });
        });
        c.on("error", () => undefined);
        c.setTimeout(5000, () => reject(new Error("no first chunk")));
        c.end("SLOW");
      });
    }
    await new Promise((res) => setTimeout(res, 200));
    // BE-09: client disconnect mid-upload releases its slot and does not leak/crash; chunked upload without content-length succeeds.
    for (let i = 0; i < 2; i++) {
      await new Promise<void>((resolve) => {
        const c = http.request(`${addr}/v1/runner/files/v1/run`, { method: "POST", headers: { authorization: `Bearer ${env.HERMES_FILES_TOKEN}`, "content-type": "application/x-tar", "content-length": "10000" } });
        c.on("error", () => undefined);
        c.write("PARTIAL");
        setTimeout(() => { c.destroy(); resolve(); }, 30);
      });
    }
    await new Promise((res) => setTimeout(res, 150));
    const chunked = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const c = http.request(`${addr}/v1/runner/files/v1/run`, { method: "POST", headers: { authorization: `Bearer ${env.HERMES_FILES_TOKEN}`, "content-type": "application/x-tar", "transfer-encoding": "chunked" } }, (res) => {
        const parts: Buffer[] = [];
        res.on("data", (d) => parts.push(Buffer.from(d)));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(parts).toString() }));
      });
      c.on("error", reject);
      c.write("CHUNK1:");
      c.end("CHUNK2");
    });
    expect(chunked.status).toBe(200);
    expect(chunked.body).toBe("out:CHUNK1:CHUNK2");
    for (let i = 0; i < 2; i++) expect((await run(`Bearer ${env.HERMES_FILES_TOKEN}`)).statusCode).toBe(200);
    // Takeover (gen bump) revokes it.
    await t.ctx.orchestrator.runnerTakeover(inst, "test");
    expect((await run(`Bearer ${env.HERMES_FILES_TOKEN}`)).statusCode).toBe(409);
  });

  it("format 2: layers + manifest, old nodes refused, dead layers collected", async () => {
    const owner = await signup(t);
    const uid = owner.auth.user.id;
    const node = await pair(owner);
    const ctok = instanceToken(t, uid);
    await tunnelAuth(ctok);
    const h = instHeaders(ctok);
    const put = (url: string, type: string, payload: string | Buffer) => t.app.inject({ method: "PUT", url, headers: { ...h, "content-type": type }, payload });
    const l1 = (await put("/internal/instance/runner/layer", "application/gzip", Buffer.from("layer-one"))).json();
    expect(l1.id).toMatch(/^[0-9a-f]{64}$/);
    const m1 = { v: 2, files: { "state.db": { s: 3, c: ["a".repeat(64)] } }, chunks: { ["a".repeat(64)]: l1.id }, layers: { [l1.id]: 9 } };
    expect((await put("/internal/instance/runner/manifest", "application/json", JSON.stringify(m1))).statusCode).toBe(200);
    // a manifest naming a chunk with no layer is refused
    expect((await put("/internal/instance/runner/manifest", "application/json", JSON.stringify({ v: 2, files: { x: { s: 1, c: ["b".repeat(64)] } }, chunks: {} }))).statusCode).toBe(400);
    // a second checkpoint that no longer uses layer one: it is deleted
    const l2 = (await put("/internal/instance/runner/layer", "application/gzip", Buffer.from("layer-two"))).json();
    const m2 = { v: 2, files: { "state.db": { s: 3, c: ["c".repeat(64)] } }, chunks: { ["c".repeat(64)]: l2.id }, layers: { [l2.id]: 9 } };
    expect((await put("/internal/instance/runner/manifest", "application/json", JSON.stringify(m2))).statusCode).toBe(200);
    const inst = await row(uid);
    expect(inst.runnerCkptKey).toMatch(/\.json$/);
    expect(await t.ctx.blobs.get(`runner/${inst.id}/l/${l1.id}.tgz`)).toBeNull();
    expect(await t.ctx.blobs.get(`runner/${inst.id}/l/${l2.id}.tgz`)).not.toBeNull();
    // sleep the container so a claim can go through
    for (let i = 0; i < 100 && (await row(uid)).status !== "asleep"; i++) {
      await t.app.inject({ method: "POST", url: "/v1/instance/sleep", headers: owner.headers, payload: { force: true } });
      await new Promise((res) => setTimeout(res, 100));
    }
    // an old node (no x-runner-ckpt) cannot read it: refused; a new one gets the manifest and its layer
    let r = await t.app.inject({ method: "POST", url: "/v1/runner/claim", headers: node.headers });
    expect(r.statusCode).toBe(409);
    expect(r.json().error.code).toBe("runner_update");
    r = await t.app.inject({ method: "POST", url: "/v1/runner/claim", headers: { ...node.headers, "x-runner-ckpt": "2" } });
    expect(r.statusCode).toBe(200);
    const got = await t.app.inject({ method: "GET", url: "/v1/runner/checkpoint", headers: node.headers });
    expect(got.headers["content-type"]).toMatch(/json/);
    expect(got.json().chunks["c".repeat(64)]).toBe(l2.id);
    const lay = await t.app.inject({ method: "GET", url: `/v1/runner/layer/${l2.id}`, headers: node.headers });
    expect(lay.body).toBe("layer-two");
  });
  it("holds another app's wake while the cloud is asleep for a computer's claim (no wake/sleep loop)", async () => {
    const owner = await signup(t);
    const uid = owner.auth.user.id;
    await t.app.inject({ method: "POST", url: "/v1/instance/wake", headers: owner.headers });
    const r0 = await row(uid);
    // The cloud was just put to sleep for a claim.
    await t.ctx.db.update(instances).set({ status: "asleep", tokenHash: null, runnerKind: "cloud", lastSleepReason: "runner_device", drainStartedAt: new Date(t.ctx.clock.now()), wakeRequestedAt: null }).where(eq(instances.id, r0.id));
    const res = await t.app.inject({ method: "POST", url: "/v1/instance/wake", headers: owner.headers });
    expect(res.statusCode).toBeLessThan(300);
    const held = await row(uid);
    expect(held.status).toBe("asleep"); // not started under the claim
    expect(held.wakeRequestedAt).not.toBeNull(); // remembered for the fallback
    // Once the hold has lapsed with no claim, the next wake starts the cloud.
    await t.ctx.db.update(instances).set({ drainStartedAt: new Date(t.ctx.clock.now() - 120_000), wakeRequestedAt: null }).where(eq(instances.id, r0.id));
    await t.app.inject({ method: "POST", url: "/v1/instance/wake", headers: owner.headers });
    const after = await row(uid);
    expect(["waking", "running"]).toContain(after.status);
  });

});
