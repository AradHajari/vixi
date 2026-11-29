import http from "node:http";
import { gunzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { createDevicePresence, RedisPresenceStore, type PresenceStore } from "../src/presence.ts";
import { fakeControl, FakeInstance, startEdge, token, until, type FakeControl, type Edge } from "./helpers.ts";

describe("BE-11 & BE-13: pipelined presence beat and shared Redis client", () => {
  it("beat() calls setMany once for 1,200 devices and RedisPresenceStore pipelines in 500-key chunks without closing borrowed client", async () => {
    const setCalls: number[] = [];
    const setManyBatches: Array<Array<[string, string]>> = [];
    const store: PresenceStore = {
      async set() { setCalls.push(1); },
      async setMany(entries) { setManyBatches.push(entries); },
      async del() {},
      async close() {},
    };
    const p = createDevicePresence({
      prefix: "staging",
      store,
      broadcast: () => {},
      warn: () => {},
      now: () => 1_700_000_000_000,
    });
    const ids = Array.from({ length: 1200 }, (_, i) => `dev-${i}`);
    p.beat(ids);
    expect(setCalls).toHaveLength(1); // only initial markEdge() on creation
    expect(setManyBatches).toHaveLength(1);
    expect(setManyBatches[0]!).toHaveLength(1201); // 1 edge marker + 1200 devices
    expect(setManyBatches[0]![0]![0]).toContain("staging:");

    const pipelineCalls: number[] = [];
    let disconnected = false;
    const fakeRedis = {
      pipeline() {
        let n = 0;
        return {
          set() { n++; return this; },
          async exec() { pipelineCalls.push(n); return []; },
        };
      },
      async set() {},
      async del() {},
      disconnect() { disconnected = true; },
    };
    const rps = new RedisPresenceStore(fakeRedis as any);
    await rps.setMany(setManyBatches[0]!, 360);
    expect(pipelineCalls).toEqual([500, 500, 201]);
    await rps.close();
    expect(disconnected).toBe(false); // borrowed client is owned by RedisBus
    await p.close();
  });
});

describe("BE-05: compressed response backpressure and compressor cleanup", () => {
  let ctrl: FakeControl;
  let edge: Edge;
  let inst: FakeInstance;

  afterEach(async () => {
    inst?.close();
    await edge?.close();
    await ctrl?.close();
  });

  it("cancels and cleans up compressed response when client aborts mid-stream", async () => {
    ctrl = await fakeControl();
    ctrl.tokens.set("inst-z", { userId: "u1", instanceId: "i1" });
    const started = await startEdge(ctrl, { streamBufferLimit: 64 * 1024 });
    edge = started.edge;

    const cancelled: string[] = [];
    const timers: NodeJS.Timeout[] = [];
    inst = new FakeInstance((f, me) => {
      me.head(f.id, 200, { "content-type": "application/json" });
      const chunk = JSON.stringify({ payload: "a".repeat(16 * 1024) }) + "\n";
      let i = 0;
      const t = setInterval(() => {
        if (i++ > 200 || cancelled.includes(f.id)) { clearInterval(t); return; }
        me.data(f.id, chunk);
      }, 5);
      timers.push(t);
    });
    await inst.connect(started.ws, "inst-z");
    inst.ws.on("message", (d) => {
      const f = JSON.parse(d.toString());
      if (f.t === "cancel") cancelled.push(f.id);
    });

    const tok = await token("u1", "d1");
    await new Promise<void>((resolve) => {
      const req = http.request(`${started.http}/u/api/sessions`, {
        headers: { authorization: `Bearer ${tok}`, "accept-encoding": "gzip" },
      }, (res) => {
        expect(res.headers["content-encoding"]).toBe("gzip");
        res.once("data", () => {
          req.destroy();
          resolve();
        });
      });
      req.on("error", () => resolve());
      req.end();
    });

    await until(() => cancelled.length > 0, 3000);
    for (const t of timers) clearInterval(t);
    expect(cancelled.length).toBeGreaterThan(0);
  });

  it("delivers a full gzip-compressed large response cleanly", async () => {
    ctrl = await fakeControl();
    ctrl.tokens.set("inst-z2", { userId: "u1", instanceId: "i1" });
    const started = await startEdge(ctrl);
    edge = started.edge;

    const big = JSON.stringify({ data: "hello-world-".repeat(25_000) });
    inst = new FakeInstance((f, me) => {
      me.head(f.id, 200, { "content-type": "application/json" });
      for (let off = 0; off < big.length; off += 32 * 1024) {
        me.data(f.id, big.slice(off, off + 32 * 1024));
      }
      me.end(f.id);
    });
    await inst.connect(started.ws, "inst-z2");

    const tok = await token("u1", "d1");
    const raw = await new Promise<Buffer>((resolve, reject) => {
      http.get(`${started.http}/u/api/sessions`, {
        headers: { authorization: `Bearer ${tok}`, "accept-encoding": "gzip" },
      }, (res) => {
        expect(res.headers["content-encoding"]).toBe("gzip");
        const bufs: Buffer[] = [];
        res.on("data", (c: Buffer) => bufs.push(c));
        res.on("end", () => resolve(Buffer.concat(bufs)));
      }).on("error", reject);
    });
    expect(gunzipSync(raw).toString("utf8")).toBe(big);
  });
});

describe("BE-18: raw Redis pub/sub fan-out and client WS bufferedAmount cap", () => {
  let ctrl: FakeControl;
  let edge: Edge;

  afterEach(async () => {
    await edge?.close();
    await ctrl?.close();
  });

  it("broadcasts raw validated JSON string without re-serializing and terminates overflowing client WS", async () => {
    ctrl = await fakeControl();
    const started = await startEdge(ctrl);
    edge = started.edge;

    const sent: string[] = [];
    let terminated = false;
    const fakeWs = {
      readyState: 1,
      bufferedAmount: 0,
      send(data: string) { sent.push(data); },
      terminate() { terminated = true; },
      close() {},
      ping() {},
    };
    const conn = { ws: fakeWs as any, userId: "u-raw", deviceId: "d-raw", alive: true, msgWindow: Date.now(), msgCount: 0, connId: "c1", connectedAt: Date.now() };
    edge.state.clientsByUser.set("u-raw", new Set([conn]));

    // Non-canonical whitespace JSON from Redis pub/sub should be forwarded verbatim without re-JSON.stringify
    const rawMsg = '{ "ch": "events", "kind": "session.activity", "body": { "x": 1 } }';
    await started.bus.subscribe("hermes:user:u-raw"); started.bus.publish("hermes:user:u-raw", rawMsg);
    expect(sent).toEqual([rawMsg]);

    // When bufferedAmount exceeds MAX_CLIENT_WS_BUFFERED (2 MiB), sendTo terminates the stalled socket instead of queuing
    fakeWs.bufferedAmount = 3 * 1024 * 1024;
    await started.bus.subscribe("hermes:user:u-raw"); started.bus.publish("hermes:user:u-raw", rawMsg);
    expect(terminated).toBe(true);
    expect(sent).toHaveLength(1);
    edge.state.clientsByUser.delete("u-raw");
  });
});
