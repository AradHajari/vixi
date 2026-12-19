import { describe, expect, it } from "@effect/vitest";
import type { DaemonCall, DaemonClient } from "@vixi/computer-use/client";
import type { DaemonEvent, ToolOutcome } from "@vixi/computer-use/protocol";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ComputerService from "./ComputerService.ts";

const makeDaemon = (respond: (call: DaemonCall) => unknown) => {
  const calls: Array<DaemonCall> = [];
  let markSubscribed = () => {};
  const subscribed = new Promise<void>((resolve) => {
    markSubscribed = resolve;
  });
  const listeners = new Set<(event: DaemonEvent) => void>();
  const client: DaemonClient = {
    request: (call) => {
      calls.push(call);
      if (call.method === "stream.subscribe") markSubscribed();
      return Promise.resolve(respond(call));
    },
    onEvent: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onClose: () => () => undefined,
    close: () => undefined,
  };
  const emit = (event: DaemonEvent) => {
    for (const listener of listeners) listener(event);
  };
  return { calls, client, emit, subscribed };
};

const peerCalls: Array<{ computerId: string; name: string }> = [];

const layer = (
  daemon: ReturnType<typeof makeDaemon>,
  settings: string | undefined,
  peerOutcome: ToolOutcome = { status: "ok", result: { apps: [{ appId: "com.figma.Desktop" }] } },
) =>
  Layer.effect(
    ComputerService.ComputerService,
    ComputerService.make("/state/computer/settings.json"),
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(ComputerService.DaemonConnector)({ connect: Effect.succeed(daemon.client) }),
        Layer.succeed(ComputerService.ComputerPeers)({
          hosts: Effect.succeed([
            {
              computerId: "studio",
              label: "Studio",
              platform: "darwin",
              local: false,
              reachable: true,
              ready: true,
              missing: [],
              actions: [],
            },
          ]),
          callTool: (computerId, name) =>
            Effect.sync(() => {
              peerCalls.push({ computerId, name });
              return peerOutcome;
            }),
        }),
        FileSystem.layerNoop(
          settings === undefined ? {} : { readFileString: () => Effect.succeed(settings) },
        ),
        Path.layer,
      ),
    ),
  );

const respond = (call: DaemonCall): unknown => {
  switch (call.method) {
    case "health":
      return { platform: "darwin", ok: true, missing: [] };
    case "grants.list":
      return ["com.apple.Notes"];
    case "audit.tail":
      return [
        {
          at: "2026-12-19T12:00:00.000Z",
          type: "act",
          threadId: "t1",
          appId: "com.apple.Notes",
          tools: ["click"],
          ok: true,
        },
      ];
    case "tool.call":
      return { status: "not_found", message: "No app Figma on this computer." };
    case "stream.subscribe":
      return { streamId: "s1" };
    default:
      return null;
  }
};

describe("ComputerService", () => {
  it.effect("runs on the chosen computer and offers others when the app is missing there", () => {
    const daemon = makeDaemon(respond);
    peerCalls.length = 0;
    return Effect.gen(function* () {
      const service = yield* ComputerService.ComputerService;
      const outcome = yield* service.callTool(
        "computer_observe",
        { appId: "com.figma.Desktop" },
        { threadId: "t1", autoApprove: true },
      );
      const toolCalls = daemon.calls.filter((call) => call.method === "tool.call");
      expect(toolCalls).toHaveLength(1);
      expect(toolCalls[0]).toMatchObject({
        method: "tool.call",
        params: { caller: { threadId: "t1", autoApprove: true } },
      });
      expect(outcome).toEqual({
        status: "not_found",
        message: "No app Figma on this computer.",
        alternatives: [{ computer: "studio", hasApp: true }],
      });
      // The alternative was only probed with computer_list; the action never moved there.
      expect(peerCalls).toEqual([{ computerId: "studio", name: "computer_list" }]);
    }).pipe(Effect.provide(layer(daemon, `{"enabled":true}`)));
  });

  it.effect("uses the default computer when the agent names none", () => {
    const daemon = makeDaemon(respond);
    peerCalls.length = 0;
    return Effect.gen(function* () {
      const service = yield* ComputerService.ComputerService;
      const outcome = yield* service.callTool("computer_act", { steps: [] }, { threadId: "t1" });
      expect(outcome.status).toBe("ok");
      expect(peerCalls).toEqual([{ computerId: "studio", name: "computer_act" }]);
      expect(daemon.calls.some((call) => call.method === "tool.call")).toBe(false);
    }).pipe(
      Effect.provide(
        layer(daemon, `{"enabled":true,"defaultComputerId":"studio"}`, {
          status: "ok",
          result: {},
        }),
      ),
    );
  });

  it.effect("shares one daemon stream between viewers and ends it after the last", () => {
    const daemon = makeDaemon(respond);
    return Effect.gen(function* () {
      const service = yield* ComputerService.ComputerService;
      const view = service
        .streamWindow({ computerId: "local", windowId: 7 })
        .pipe(Stream.take(1), Stream.runCollect);
      const first = yield* Effect.forkChild(view);
      const second = yield* Effect.forkChild(view);
      yield* Effect.promise(() => daemon.subscribed);
      expect(daemon.calls.filter((call) => call.method === "stream.subscribe")).toHaveLength(1);
      daemon.emit({
        event: "frame",
        frame: {
          streamId: "s1",
          seq: 1,
          windowId: 7,
          width: 1,
          height: 1,
          mime: "image/png",
          data: "",
          at: 0,
        },
      });
      yield* Fiber.join(first);
      yield* Fiber.join(second);
      expect(daemon.calls.filter((call) => call.method === "stream.ack")).toHaveLength(2);
      expect(daemon.calls.filter((call) => call.method === "stream.unsubscribe")).toEqual([
        { method: "stream.unsubscribe", params: { streamId: "s1" } },
      ]);
    }).pipe(Effect.provide(layer(daemon, undefined)));
  });

  it.effect("lists consent requests until answered, resolves waiters, and forwards stop", () => {
    const daemon = makeDaemon(respond);
    return Effect.gen(function* () {
      const service = yield* ComputerService.ComputerService;
      const st = yield* service.status;
      expect(st.allowedApps).toEqual(["com.apple.Notes"]);
      daemon.emit({
        event: "consent",
        request: {
          requestId: "r1",
          device: "Arads-MacBook-Pro.local",
          threadId: "t1",
          appId: "com.apple.Notes",
          reason: "control_app",
          createdAt: 1,
        },
      });
      // Local daemon hostname is normalized to LOCAL_COMPUTER_ID so streamWindow matches.
      expect(
        (yield* SubscriptionRef.get(service.consent)).map((entry) => entry.computerId),
      ).toEqual(["local"]);
      const waiting = yield* Effect.forkChild(service.waitForConsent("r1"));
      yield* service.respondConsent("r1", "session");
      expect(yield* Fiber.join(waiting)).toBe(true);
      expect(yield* SubscriptionRef.get(service.consent)).toEqual([]);
      yield* service.stop({ threadId: "t1" });
      expect(daemon.calls.slice(-2)).toEqual([
        { method: "consent.respond", params: { requestId: "r1", scope: "session" } },
        { method: "stop", params: { threadId: "t1" } },
      ]);
      const audit = yield* service.auditTail(10);
      expect(audit).toEqual([
        {
          at: Date.parse("2026-12-19T12:00:00.000Z"),
          threadId: "t1",
          tool: "act:click",
          appId: "com.apple.Notes",
          outcome: "ok",
        },
      ]);
    }).pipe(Effect.provide(layer(daemon, `{"enabled":true}`)));
  });

  it.effect("does not connect to the daemon while computer use is disabled", () => {
    const daemon = makeDaemon(respond);
    return Effect.gen(function* () {
      const service = yield* ComputerService.ComputerService;
      const st = yield* service.status;
      expect(st.enabled).toBe(false);
      expect(st.allowedApps).toEqual([]);
      expect(yield* service.auditTail()).toEqual([]);
      expect(daemon.calls).toEqual([]);
    }).pipe(Effect.provide(layer(daemon, undefined)));
  });
});
