import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { BROWSER_EXTENSION_PAIRING_TTL_MS } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import * as ChromeExtensionBridge from "./ChromeExtensionBridge.ts";

const layer = ChromeExtensionBridge.layer.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-chrome-extension-" })),
  Layer.provideMerge(NodeServices.layer),
);

const pairRequest = (code: string) => ({ code, label: "Work laptop", browser: "chrome" });

it.effect("pairs once with a one-time code, case- and dash-insensitively", () =>
  Effect.gen(function* () {
    const bridge = yield* ChromeExtensionBridge.ChromeExtensionBridge;
    const pairing = yield* bridge.createPairing({ server: "https://vixi.test/" });
    expect(pairing.code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(pairing.url).toBe(`https://vixi.test/settings/browser?pair=${pairing.code}`);

    const wrong = yield* bridge.pair(pairRequest("AAAA-AAAA")).pipe(Effect.flip);
    expect(wrong._tag).toBe("BrowserExtensionError");

    const paired = yield* bridge.pair(pairRequest(pairing.code.replace("-", "").toLowerCase()));
    expect(yield* bridge.authenticate(paired.token)).toEqual(Option.some(paired.deviceId));
    expect(yield* bridge.authenticate("forged")).toEqual(Option.none());
    const state = yield* bridge.state;
    expect(state.defaultDeviceId).toBe(paired.deviceId);
    expect(state.pairing).toBeNull();

    const reused = yield* bridge.pair(pairRequest(pairing.code)).pipe(Effect.flip);
    expect(reused.message).toContain("expired");
  }).pipe(Effect.provide(layer)),
);

it.effect("refuses an expired pairing code", () =>
  Effect.gen(function* () {
    const bridge = yield* ChromeExtensionBridge.ChromeExtensionBridge;
    const pairing = yield* bridge.createPairing({ server: "" });
    expect(pairing.url).toBe(`/settings/browser?pair=${pairing.code}`);
    yield* TestClock.adjust(BROWSER_EXTENSION_PAIRING_TTL_MS + 1);
    const expired = yield* bridge.pair(pairRequest(pairing.code)).pipe(Effect.flip);
    expect(expired.message).toContain("expired");
    // Expiry is published, so clients stop showing a dead code.
    expect((yield* bridge.state).pairing).toBeNull();
  }).pipe(Effect.provide(layer)),
);

it.effect("revoking the default hands it on, and thread targets never mix devices' tab ids", () =>
  Effect.gen(function* () {
    const bridge = yield* ChromeExtensionBridge.ChromeExtensionBridge;
    const first = yield* bridge.pair(
      pairRequest((yield* bridge.createPairing({ server: "" })).code),
    );
    const second = yield* bridge.pair(
      pairRequest((yield* bridge.createPairing({ server: "" })).code),
    );
    expect((yield* bridge.state).defaultDeviceId).toBe(first.deviceId);

    yield* bridge.rememberTarget("thread-1", { deviceId: first.deviceId, tabId: 3 });
    yield* bridge.rememberTarget("thread-1", { deviceId: second.deviceId });
    expect((yield* bridge.state).threadTargets).toEqual({
      "thread-1": { deviceId: second.deviceId, tabId: null },
    });

    yield* bridge.revokeDevice(first.deviceId);
    expect((yield* bridge.state).defaultDeviceId).toBe(second.deviceId);
    yield* bridge.revokeDevice(second.deviceId);
    const state = yield* bridge.state;
    expect(state.defaultDeviceId).toBeNull();
    expect(state.threadTargets).toBeUndefined();
  }).pipe(Effect.provide(layer)),
);

it.effect("round-trips tool.invoke over the socket and closes revoked browsers", () =>
  Effect.gen(function* () {
    const bridge = yield* ChromeExtensionBridge.ChromeExtensionBridge;
    const pairing = yield* bridge.createPairing({ server: "" });
    const { deviceId } = yield* bridge.pair(pairRequest(pairing.code));
    const sent = yield* Queue.unbounded<string>();
    const closed = yield* Queue.unbounded<number>();
    const attached = yield* bridge.attach(deviceId, {
      send: (frame) => Queue.offer(sent, frame).pipe(Effect.asVoid),
      close: (code) => Queue.offer(closed, code).pipe(Effect.asVoid),
    });

    yield* attached.receive(
      JSON.stringify({ jsonrpc: "2.0", id: "r1", method: "node.register", params: { tools: [] } }),
    );
    expect(JSON.parse(yield* Queue.take(sent))).toEqual({
      jsonrpc: "2.0",
      id: "r1",
      result: { ok: true },
    });
    yield* attached.receive(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "tabs.update",
        params: { tabs: [{ tabId: 3, url: "https://a.test", title: "A", active: true }] },
      }),
    );
    expect(yield* bridge.resolveTarget({ requestedTab: "a.test" })).toEqual({
      deviceId,
      tabId: 3,
    });

    const call = yield* bridge
      .invoke({ deviceId, tool: "browser.click", args: { ref: "e1" }, timeoutMs: 15_000 })
      .pipe(Effect.forkChild);
    const request = JSON.parse(yield* Queue.take(sent));
    expect(request).toMatchObject({
      method: "tool.invoke",
      params: { tool: "browser.click", args: { ref: "e1" }, timeout_s: 15 },
    });
    yield* attached.receive(
      JSON.stringify({
        jsonrpc: "2.0",
        id: request.id,
        result: { call_id: request.params.call_id, ok: true, result: { clicked: true } },
      }),
    );
    expect(yield* Fiber.join(call)).toMatchObject({ ok: true, result: { clicked: true } });

    const failing = yield* bridge
      .invoke({ deviceId, tool: "browser.click", args: {}, timeoutMs: 1_000 })
      .pipe(Effect.flip, Effect.forkChild);
    const failingRequest = JSON.parse(yield* Queue.take(sent));
    yield* attached.receive(
      JSON.stringify({
        jsonrpc: "2.0",
        id: failingRequest.id,
        result: { ok: false, result: { code: "covered", message: "An overlay covers it." } },
      }),
    );
    expect(yield* Fiber.join(failing)).toMatchObject({
      _tag: "BrowserExtensionToolError",
      code: "covered",
    });

    const timedOut = yield* bridge
      .invoke({ deviceId, tool: "browser.wait", args: {}, timeoutMs: 1_000 })
      .pipe(Effect.flip, Effect.forkChild);
    yield* Queue.take(sent);
    yield* TestClock.adjust("10 seconds");
    expect(yield* Fiber.join(timedOut)).toMatchObject({ code: "timeout" });
    expect(JSON.parse(yield* Queue.take(sent))).toMatchObject({ method: "tool.cancel" });

    yield* bridge.revokeDevice(deviceId);
    expect(yield* Queue.take(closed)).toBe(ChromeExtensionBridge.CLOSE_REVOKED);
    expect((yield* bridge.state).devices).toEqual([]);
  }).pipe(Effect.provide(layer)),
);

it.effect("streams a tab only while viewed and acks each frame once every viewer released it", () =>
  Effect.gen(function* () {
    const bridge = yield* ChromeExtensionBridge.ChromeExtensionBridge;
    const pairing = yield* bridge.createPairing({ server: "" });
    const { deviceId } = yield* bridge.pair(pairRequest(pairing.code));
    const sent = yield* Queue.unbounded<{ id?: number; method: string; params: any }>();
    const attached = yield* bridge.attach(deviceId, {
      send: (frame) => Queue.offer(sent, JSON.parse(frame)).pipe(Effect.asVoid),
      close: () => Effect.void,
    });
    const reply = (id: number | undefined, result: unknown) =>
      attached.receive(JSON.stringify({ jsonrpc: "2.0", id, result }));
    const frame = (seq: number) =>
      attached.receive(
        JSON.stringify({
          jsonrpc: "2.0",
          method: "stream.frame",
          params: {
            streamId: "s1",
            seq,
            tabId: 3,
            data: Buffer.from(`jpeg${seq}`).toString("base64"),
            viewport: { width: 800, height: 600, dpr: 2 },
          },
        }),
      );

    const firstScope = yield* Scope.make();
    const first = yield* bridge
      .watchStream({ deviceId, tab: 3 })
      .pipe(Scope.provide(firstScope), Effect.forkChild);
    const start = yield* Queue.take(sent);
    expect(start).toMatchObject({ method: "stream.start", params: { tab: "3" } });
    yield* reply(start.id, { streamId: "s1", tabId: 3, viewport: { width: 800, height: 600 } });
    const firstWatch = yield* Fiber.join(first);
    const secondScope = yield* Scope.make();
    const secondWatch = yield* bridge
      .watchStream({ deviceId, tab: 3 })
      .pipe(Scope.provide(secondScope));
    expect(yield* Queue.size(sent)).toBe(0);

    yield* frame(1);
    expect(yield* Queue.size(sent)).toBe(0);
    // Neither viewer took frame 1, so frame 2 replaces it and frees the extension's slot.
    yield* frame(2);
    expect(yield* Queue.take(sent)).toMatchObject({ method: "stream.ack", params: { seq: 1 } });
    const seen = yield* firstWatch.take;
    expect(new TextDecoder().decode(seen.data)).toBe("jpeg2");
    const secondSeen = yield* secondWatch.take;
    yield* seen.release;
    expect(yield* Queue.size(sent)).toBe(0);
    yield* secondSeen.release;
    expect(yield* Queue.take(sent)).toMatchObject({ method: "stream.ack", params: { seq: 2 } });

    yield* Scope.close(firstScope, Exit.void);
    expect(yield* Queue.size(sent)).toBe(0);
    yield* Scope.close(secondScope, Exit.void);
    expect(yield* Queue.take(sent)).toMatchObject({
      method: "stream.stop",
      params: { streamId: "s1" },
    });

    const thirdScope = yield* Scope.make();
    const third = yield* bridge
      .watchStream({ deviceId })
      .pipe(Scope.provide(thirdScope), Effect.forkChild);
    const restart = yield* Queue.take(sent);
    expect(restart.method).toBe("stream.start");
    yield* reply(restart.id, { streamId: "s2", tabId: 5 });
    const thirdWatch = yield* Fiber.join(third);
    yield* attached.detach;
    expect((yield* Effect.flip(thirdWatch.take))._tag).toBe("ExtensionStreamEnded");
    yield* Scope.close(thirdScope, Exit.void);
  }).pipe(Effect.provide(layer)),
);

it.effect("a viewer leaving while the stream starts still stops it once started", () =>
  Effect.gen(function* () {
    const bridge = yield* ChromeExtensionBridge.ChromeExtensionBridge;
    const { deviceId } = yield* bridge.pair(
      pairRequest((yield* bridge.createPairing({ server: "" })).code),
    );
    const sent = yield* Queue.unbounded<{ id?: number; method: string; params: any }>();
    const attached = yield* bridge.attach(deviceId, {
      send: (frame) => Queue.offer(sent, JSON.parse(frame)).pipe(Effect.asVoid),
      close: () => Effect.void,
    });
    const viewer = yield* Effect.scoped(bridge.watchStream({ deviceId, tab: 3 })).pipe(
      Effect.forkChild,
    );
    const start = yield* Queue.take(sent);
    const leaving = yield* Fiber.interrupt(viewer).pipe(Effect.forkChild);
    yield* attached.receive(
      JSON.stringify({ jsonrpc: "2.0", id: start.id, result: { streamId: "s9", tabId: 3 } }),
    );
    yield* Fiber.join(leaving);
    expect(yield* Queue.take(sent)).toMatchObject({
      method: "stream.stop",
      params: { streamId: "s9" },
    });
  }).pipe(Effect.provide(layer)),
);
