// oxlint-disable effecttsgo/node-builtin-import -- token hashing, constant-time compares and the dist zip's crc32 are synchronous
import * as NodeCrypto from "node:crypto";
import * as NodeZlib from "node:zlib";

import {
  BROWSER_EXTENSION_DOWNLOAD_PATH,
  BROWSER_EXTENSION_PAIR_PATH,
  BROWSER_EXTENSION_PAIRING_TTL_MS,
  BROWSER_EXTENSION_PROTOCOL,
  BROWSER_EXTENSION_WS_PATH,
  BrowserExtensionError,
  BrowserExtensionPairRequest,
  type BrowserExtensionConnectRequest,
  type BrowserExtensionDevice,
  type BrowserExtensionInstall,
  type BrowserExtensionPairing,
  type BrowserExtensionState,
  type BrowserExtensionTab,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as Socket from "effect/socket/Socket";

import * as HostProcess from "@t3tools/shared/HostProcess";

import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import {
  type ExtensionToolResult,
  formatPairingCode,
  jsonRpcError,
  jsonRpcNotification,
  jsonRpcRequest,
  jsonRpcResult,
  normalizePairingCode,
  asTabId,
  PAIRING_CODE_LENGTH,
  pairingCodeFromBytes,
  parseExtensionMessage,
  resolveExtensionTarget,
  toExtensionTab,
} from "./chromeExtensionRouting.ts";
import { makeStreamHub, type WatchStream } from "./ChromeExtensionStreams.ts";

export const BROWSER_EXTENSION_SUBPROTOCOL = "vixi-browser";
export const CLOSE_UNAUTHORIZED = 4401;
export const CLOSE_REVOKED = 4403;
const CLOSE_REPLACED = 4409;
const MAX_FAILED_PAIR_ATTEMPTS = 10;
// The extension enforces the tool's own timeout; this covers the round trip.
const INVOKE_GRACE_MS = 5_000;
/** The extension's `maxTimeoutS`; a longer `timeout_s` is clamped there. */
export const EXTENSION_MAX_TIMEOUT_S = 960;
const STREAM_REQUEST_TIMEOUT_MS = 15_000;

export class BrowserExtensionToolError extends Schema.TaggedError<BrowserExtensionToolError>()(
  "BrowserExtensionToolError",
  { code: Schema.String, message: Schema.String },
) {}

const StoredDevice = Schema.Struct({
  deviceId: Schema.String,
  label: Schema.String,
  browser: Schema.String,
  extensionVersion: Schema.optional(Schema.String),
  pairedAt: Schema.String,
  tokenHash: Schema.String,
});
type StoredDevice = typeof StoredDevice.Type;
const Store = Schema.Struct({
  devices: Schema.Array(StoredDevice),
  defaultDeviceId: Schema.NullOr(Schema.String),
});
type Store = typeof Store.Type;
const decodeStore = Schema.decodeUnknownOption(Schema.fromJsonString(Store));
const encodeStore = Schema.encodeEffect(Schema.fromJsonString(Store));
const isoFromMillis = (millis: number) => DateTime.formatIso(DateTime.makeUnsafe(millis));

export interface ExtensionSocketIo {
  readonly send: (frame: string) => Effect.Effect<void>;
  readonly close: (code: number, reason: string) => Effect.Effect<void>;
}

export interface AttachedExtension {
  readonly receive: (frame: string) => Effect.Effect<void>;
  readonly detach: Effect.Effect<void>;
}

export type ExtensionTarget = "extension" | "builtin";

export class ChromeExtensionBridge extends Context.Service<
  ChromeExtensionBridge,
  {
    readonly state: Effect.Effect<BrowserExtensionState>;
    readonly changes: Stream.Stream<BrowserExtensionState>;
    readonly createPairing: (input: {
      readonly server: string;
    }) => Effect.Effect<BrowserExtensionPairing, BrowserExtensionError>;
    readonly cancelPairing: Effect.Effect<void>;
    /** Consumes the one-time code; the first paired device becomes the default. */
    readonly pair: (
      input: typeof BrowserExtensionPairRequest.Type,
    ) => Effect.Effect<
      { readonly deviceId: string; readonly token: string },
      BrowserExtensionError
    >;
    readonly authenticate: (token: string) => Effect.Effect<Option.Option<string>>;
    readonly attach: (deviceId: string, io: ExtensionSocketIo) => Effect.Effect<AttachedExtension>;
    readonly revokeDevice: (deviceId: string) => Effect.Effect<void, BrowserExtensionError>;
    readonly setDefaultDevice: (
      deviceId: string | null,
    ) => Effect.Effect<void, BrowserExtensionError>;
    readonly openExtensionsPage: Effect.Effect<void, BrowserExtensionError>;
    readonly invoke: (input: {
      readonly deviceId: string;
      readonly tool: string;
      readonly args: unknown;
      readonly timeoutMs: number;
    }) => Effect.Effect<ExtensionToolResult, BrowserExtensionError | BrowserExtensionToolError>;
    readonly resolveTarget: (input: {
      readonly requestedDeviceId?: string | undefined;
      readonly requestedTab?: string | number | undefined;
    }) => Effect.Effect<
      { readonly deviceId: string; readonly tabId?: number } | null,
      BrowserExtensionError
    >;
    /** Per-thread memory of the last browser an agent drove, so `target:"auto"` stays put. */
    readonly lastTarget: (threadId: string) => ExtensionTarget | undefined;
    /** Publishes extension choices in `threadTargets`, so the thread's preview streams that tab. */
    readonly rememberTarget: (
      threadId: string,
      target: "builtin" | { readonly deviceId: string; readonly tabId?: number | undefined },
    ) => Effect.Effect<void>;
    readonly connectRequest: (input: {
      readonly server: string;
    }) => Effect.Effect<BrowserExtensionConnectRequest, BrowserExtensionError>;
    readonly downloadZip: Effect.Effect<Uint8Array | null>;
    /** Live frames of a tab while the scope is open; see `ChromeExtensionStreams`. */
    readonly watchStream: WatchStream;
  }
>()("t3/preview/ChromeExtensionBridge") {}

export const hashToken = (token: string) =>
  NodeCrypto.createHash("sha256").update(token).digest("base64url");

const constantTimeEqual = (left: string, right: string) => {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && NodeCrypto.timingSafeEqual(a, b);
};

interface LiveConnection {
  readonly io: ExtensionSocketIo;
  readonly pending: Map<string | number, Deferred.Deferred<ExtensionToolResult>>;
  tabs: ReadonlyArray<BrowserExtensionTab>;
  tools: ReadonlyArray<string>;
}

interface ActivePairing {
  readonly code: string;
  readonly pairing: BrowserExtensionPairing;
  readonly expiresAtMs: number;
  failures: number;
}

const resolveDistDir = Effect.fn("ChromeExtensionBridge.resolveDistDir")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const override = yield* Config.String("VIXI_BROWSER_EXTENSION_DIR").pipe(
    Config.option,
    Effect.orElseSucceed(() => Option.none<string>()),
  );
  const candidates = [
    ...Option.toArray(override),
    path.join(import.meta.dirname, "browser-extension"),
    path.join(import.meta.dirname, "../../../browser-extension/dist"),
    path.join(import.meta.dirname, "../../browser-extension/dist"),
  ];
  for (const candidate of candidates) {
    const resolved = path.resolve(candidate);
    const exists = yield* fs
      .exists(path.join(resolved, "manifest.json"))
      .pipe(Effect.orElseSucceed(() => false));
    if (exists) return resolved;
  }
  return null;
});

/** A stored (uncompressed) zip: enough for an unpacked extension, with no new dependency. */
export const buildStoredZip = (entries: ReadonlyArray<{ name: string; data: Uint8Array }>) => {
  const local: Array<Uint8Array> = [];
  const central: Array<Uint8Array> = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name);
    const crc = NodeZlib.crc32(entry.data);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x0800, 6);
    header.writeUInt32LE(crc, 14);
    header.writeUInt32LE(entry.data.byteLength, 18);
    header.writeUInt32LE(entry.data.byteLength, 22);
    header.writeUInt16LE(name.byteLength, 26);
    local.push(header, name, entry.data);
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50, 0);
    record.writeUInt16LE(20, 4);
    record.writeUInt16LE(20, 6);
    record.writeUInt16LE(0x0800, 8);
    record.writeUInt32LE(crc, 16);
    record.writeUInt32LE(entry.data.byteLength, 20);
    record.writeUInt32LE(entry.data.byteLength, 24);
    record.writeUInt16LE(name.byteLength, 28);
    record.writeUInt32LE(offset, 42);
    central.push(record, name);
    offset += header.byteLength + name.byteLength + entry.data.byteLength;
  }
  const centralSize = central.reduce((total, part) => total + part.byteLength, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...local, ...central, end]));
};

const make = Effect.gen(function* () {
  const layerScope = yield* Effect.scope;
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const processRunner = yield* ProcessRunner.ProcessRunner;
  const storePath = path.join(config.stateDir, "browser-extension.json");
  const distDir = yield* resolveDistDir();
  const storeUrl = yield* Config.String("VIXI_BROWSER_EXTENSION_STORE_URL").pipe(
    Config.option,
    Effect.orElseSucceed(() => Option.none<string>()),
  );
  const install: BrowserExtensionInstall = {
    folderPath: distDir,
    downloadPath: distDir === null ? null : BROWSER_EXTENSION_DOWNLOAD_PATH,
    storeUrl: Option.getOrNull(storeUrl),
  };

  const raw = yield* fs.readFileString(storePath).pipe(Effect.option);
  const loaded = Option.flatMap(raw, decodeStore);
  if (Option.isSome(raw) && Option.isNone(loaded)) {
    yield* Effect.logWarning(
      "browser extension store is unreadable; paired browsers must pair again",
    );
  }
  let store: Store = Option.getOrElse(loaded, () => ({ devices: [], defaultDeviceId: null }));
  let pairing: ActivePairing | null = null;
  const live = new Map<string, LiveConnection>();
  const lastSeen = new Map<string, string>();
  const threadTargets = new Map<string, ExtensionTarget>();
  const extensionThreads = new Map<string, { deviceId: string; tabId: number | null }>();
  let nextRpcId = 0;
  let persistSeq = 0;

  const devices = (): ReadonlyArray<BrowserExtensionDevice> =>
    store.devices.map((device) => {
      const connection = live.get(device.deviceId);
      const seen = lastSeen.get(device.deviceId);
      return {
        deviceId: device.deviceId,
        label: device.label,
        browser: device.browser,
        ...(device.extensionVersion === undefined
          ? {}
          : { extensionVersion: device.extensionVersion }),
        online: connection !== undefined,
        pairedAt: device.pairedAt,
        ...(seen === undefined ? {} : { lastSeenAt: seen }),
        tabs: connection?.tabs ?? [],
      };
    });

  const snapshot = (now: number): BrowserExtensionState => ({
    devices: devices(),
    defaultDeviceId: store.defaultDeviceId,
    pairing: pairing !== null && pairing.expiresAtMs > now ? pairing.pairing : null,
    install,
    ...(extensionThreads.size === 0 ? {} : { threadTargets: Object.fromEntries(extensionThreads) }),
  });

  const stateRef = yield* SubscriptionRef.make(snapshot(yield* Clock.currentTimeMillis));
  const publish = Effect.flatMap(Clock.currentTimeMillis, (now) =>
    SubscriptionRef.set(stateRef, snapshot(now)),
  );

  const persist = Effect.gen(function* () {
    // Unique per write: two overlapping writes must not share (and truncate) one temp file.
    const temporary = `${storePath}.${process.pid}.${++persistSeq}.tmp`;
    yield* fs.writeFileString(temporary, `${yield* encodeStore(store)}\n`, { mode: 0o600 });
    yield* fs.rename(temporary, storePath);
  }).pipe(
    Effect.catch((cause) => Effect.logWarning("browser extension store write failed", { cause })),
  );

  const now = Effect.map(Clock.currentTimeMillis, isoFromMillis);

  const createPairing = Effect.fn("ChromeExtensionBridge.createPairing")(function* (input: {
    readonly server: string;
  }) {
    const code = pairingCodeFromBytes(NodeCrypto.randomBytes(PAIRING_CODE_LENGTH));
    const nowMs = yield* Clock.currentTimeMillis;
    const expiresAtMs = nowMs + BROWSER_EXTENSION_PAIRING_TTL_MS;
    const server = input.server.replace(/\/+$/, "");
    const created: BrowserExtensionPairing = {
      code: formatPairingCode(code),
      url: `${server}/settings/browser?pair=${formatPairingCode(code)}`,
      server,
      expiresAt: isoFromMillis(expiresAtMs),
    };
    const active: ActivePairing = { code, pairing: created, expiresAtMs, failures: 0 };
    pairing = active;
    yield* publish;
    // Clients show the code until state says otherwise, so expiry has to publish too.
    yield* Effect.sleep(BROWSER_EXTENSION_PAIRING_TTL_MS).pipe(
      Effect.andThen(
        Effect.suspend(() => {
          if (pairing !== active) return Effect.void;
          pairing = null;
          return publish;
        }),
      ),
      Effect.forkIn(layerScope),
    );
    return created;
  });

  const cancelPairing = Effect.suspend(() => {
    pairing = null;
    return publish;
  }).pipe(Effect.withSpan("ChromeExtensionBridge.cancelPairing"));

  const pair = Effect.fn("ChromeExtensionBridge.pair")(function* (
    input: typeof BrowserExtensionPairRequest.Type,
  ) {
    const nowMs = yield* Clock.currentTimeMillis;
    const active = pairing;
    if (active === null || active.expiresAtMs <= nowMs) {
      return yield* new BrowserExtensionError({
        message: "This pairing code expired. Create a new one in Settings → Browser.",
      });
    }
    if (!constantTimeEqual(normalizePairingCode(input.code), active.code)) {
      active.failures += 1;
      if (active.failures >= MAX_FAILED_PAIR_ATTEMPTS) {
        pairing = null;
        yield* publish;
      }
      return yield* new BrowserExtensionError({ message: "That pairing code is not valid." });
    }
    pairing = null;
    const deviceId = NodeCrypto.randomUUID();
    const token = NodeCrypto.randomBytes(32).toString("base64url");
    store = {
      devices: [
        ...store.devices,
        {
          deviceId,
          label: input.label.slice(0, 120) || "Browser",
          browser: input.browser.slice(0, 32) || "chrome",
          ...(input.extensionVersion === undefined
            ? {}
            : { extensionVersion: input.extensionVersion.slice(0, 32) }),
          pairedAt: isoFromMillis(nowMs),
          tokenHash: hashToken(token),
        },
      ],
      defaultDeviceId: store.defaultDeviceId ?? deviceId,
    };
    yield* persist;
    yield* publish;
    return { deviceId, token };
  });

  const authenticate = (token: string) =>
    Effect.sync(() => {
      const hash = hashToken(token);
      const device = store.devices.find((candidate) =>
        constantTimeEqual(candidate.tokenHash, hash),
      );
      return Option.fromNullishOr(device?.deviceId);
    });

  const streamRequest = Effect.fn("ChromeExtensionBridge.streamRequest")(function* (
    deviceId: string,
    method: string,
    params: unknown,
  ) {
    const connection = live.get(deviceId);
    if (!connection) {
      return yield* new BrowserExtensionError({ message: "That browser is offline." });
    }
    const rpcId = ++nextRpcId;
    const deferred = yield* Deferred.make<ExtensionToolResult>();
    connection.pending.set(rpcId, deferred);
    const outcome = yield* connection.io
      .send(jsonRpcRequest(rpcId, method, params))
      .pipe(
        Effect.andThen(Deferred.await(deferred)),
        Effect.timeoutOption(STREAM_REQUEST_TIMEOUT_MS),
        Effect.ensuring(Effect.sync(() => connection.pending.delete(rpcId))),
      );
    if (Option.isNone(outcome)) {
      return yield* new BrowserExtensionError({ message: `${method} timed out.` });
    }
    if (!outcome.value.ok) {
      const raw = outcome.value.result as {
        message?: unknown;
        error?: { message?: unknown };
      } | null;
      const failure = raw?.error ?? raw;
      return yield* new BrowserExtensionError({
        message: String(failure?.message ?? `${method} failed.`),
      });
    }
    return outcome.value.raw;
  });

  const streams = makeStreamHub({
    request: streamRequest,
    send: (deviceId, method, params) =>
      Effect.suspend(
        () =>
          live.get(deviceId)?.io.send(jsonRpcRequest(++nextRpcId, method, params)) ?? Effect.void,
      ),
  });

  const failPending = (connection: LiveConnection, message: string) =>
    Effect.forEach(
      connection.pending.values(),
      (deferred) =>
        Deferred.succeed(deferred, {
          ok: false,
          result: { code: "disconnected", message },
        }),
      { discard: true },
    );

  const updateStoredDevice = (deviceId: string, update: Partial<StoredDevice>) => {
    store = {
      ...store,
      devices: store.devices.map((device) =>
        device.deviceId === deviceId ? { ...device, ...update } : device,
      ),
    };
  };

  const attach = Effect.fn("ChromeExtensionBridge.attach")(function* (
    deviceId: string,
    io: ExtensionSocketIo,
  ) {
    const previous = live.get(deviceId);
    const connection: LiveConnection = { io, pending: new Map(), tabs: [], tools: [] };
    live.set(deviceId, connection);
    if (previous) {
      yield* failPending(previous, "The browser reconnected.");
      yield* streams.endDevice(deviceId, "The browser reconnected.");
      yield* previous.io.close(CLOSE_REPLACED, "replaced by a newer connection");
    }
    lastSeen.set(deviceId, yield* now);
    yield* publish;

    const receive = Effect.fn("ChromeExtensionBridge.receive")(function* (frame: string) {
      if (live.get(deviceId) !== connection) return;
      lastSeen.set(deviceId, yield* now);
      const message = parseExtensionMessage(frame);
      switch (message._tag) {
        case "register": {
          const params = message.params;
          const text = (value: unknown, max: number) =>
            typeof value === "string" && value.length > 0 ? value.slice(0, max) : undefined;
          const label = text(params.label, 120);
          const browser = text(params.browser, 32);
          const extensionVersion = text(params.extensionVersion, 32);
          updateStoredDevice(deviceId, {
            ...(label ? { label } : {}),
            ...(browser ? { browser } : {}),
            ...(extensionVersion ? { extensionVersion } : {}),
          });
          connection.tools = Array.isArray(params.tools)
            ? params.tools.filter((tool): tool is string => typeof tool === "string")
            : [];
          yield* io.send(jsonRpcResult(message.id, { ok: true }));
          yield* persist;
          return yield* publish;
        }
        case "ping":
          return yield* io.send(jsonRpcResult(message.id, { ok: true }));
        case "tabs":
          connection.tabs = message.tabs.flatMap((tab) => {
            const parsed = toExtensionTab(tab);
            return parsed ? [parsed] : [];
          });
          return yield* publish;
        case "streamFrame":
          return yield* streams.frame(deviceId, message.params);
        case "streamEnded":
          return yield* streams.ended(deviceId, message.params);
        case "response": {
          const deferred = connection.pending.get(message.id);
          if (deferred) yield* Deferred.succeed(deferred, message.result);
          return;
        }
        case "unknownRequest":
          return yield* io.send(
            jsonRpcError(message.id, -32601, `Unknown method ${message.method}`),
          );
        case "ignored":
          return;
      }
    });

    const detach = Effect.gen(function* () {
      if (live.get(deviceId) !== connection) return;
      live.delete(deviceId);
      lastSeen.set(deviceId, yield* now);
      yield* failPending(connection, "The browser disconnected.");
      yield* streams.endDevice(deviceId, "The browser disconnected.");
      yield* publish;
    });

    return { receive, detach } satisfies AttachedExtension;
  });

  const revokeDevice = Effect.fn("ChromeExtensionBridge.revokeDevice")(function* (
    deviceId: string,
  ) {
    if (!store.devices.some((device) => device.deviceId === deviceId)) {
      return yield* new BrowserExtensionError({ message: "That browser is not paired." });
    }
    const remaining = store.devices.filter((device) => device.deviceId !== deviceId);
    // Revoking the default hands it to another paired browser (an online one first).
    const nextDefault =
      store.defaultDeviceId !== deviceId
        ? store.defaultDeviceId
        : ((remaining.find((device) => live.has(device.deviceId)) ?? remaining[0])?.deviceId ??
          null);
    store = { devices: remaining, defaultDeviceId: nextDefault };
    for (const [threadId, target] of extensionThreads) {
      if (target.deviceId === deviceId) extensionThreads.delete(threadId);
    }
    const connection = live.get(deviceId);
    live.delete(deviceId);
    lastSeen.delete(deviceId);
    if (connection) {
      yield* failPending(connection, "The browser was disconnected from Vixi.");
      yield* streams.endDevice(deviceId, "The browser was disconnected from Vixi.");
      yield* connection.io.close(CLOSE_REVOKED, "revoked");
    }
    yield* persist;
    yield* publish;
  });

  const setDefaultDevice = Effect.fn("ChromeExtensionBridge.setDefaultDevice")(function* (
    deviceId: string | null,
  ) {
    if (deviceId !== null && !store.devices.some((device) => device.deviceId === deviceId)) {
      return yield* new BrowserExtensionError({ message: "That browser is not paired." });
    }
    store = { ...store, defaultDeviceId: deviceId };
    yield* persist;
    yield* publish;
  });

  const openExtensionsPage = Effect.fn("ChromeExtensionBridge.openExtensionsPage")(function* () {
    const platform = yield* HostProcess.Platform;
    const display = yield* Config.String("DISPLAY").pipe(
      Config.orElse(() => Config.String("WAYLAND_DISPLAY")),
      Config.option,
      Effect.orElseSucceed(() => Option.none<string>()),
    );
    const hasDisplay = Option.isSome(display);
    if (platform === "linux" && !hasDisplay) {
      return yield* new BrowserExtensionError({
        message:
          "Vixi's server runs on a machine without a desktop. Open chrome://extensions in your browser and load the extension from there.",
      });
    }
    const run = (command: string, args: ReadonlyArray<string>) =>
      processRunner.run({ command, args, timeout: "10 seconds" }).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      );
    const tryAll = Effect.fn(function* (
      attempts: ReadonlyArray<readonly [string, ReadonlyArray<string>]>,
    ) {
      for (const [command, args] of attempts) if (yield* run(command, args)) return true;
      return false;
    });
    // Generic URL openers refuse chrome:// URLs, so the browser binary gets them directly.
    const opened = yield* tryAll(
      platform === "darwin"
        ? [
            ["open", ["-a", "Google Chrome", "chrome://extensions"]],
            ["open", ["-a", "Chromium", "chrome://extensions"]],
          ]
        : platform === "win32"
          ? [["cmd", ["/c", "start", "", "chrome", "chrome://extensions"]]]
          : [
              ["google-chrome", ["chrome://extensions"]],
              ["chromium", ["chrome://extensions"]],
              ["chromium-browser", ["chrome://extensions"]],
            ],
    );
    if (distDir !== null) {
      yield* tryAll(
        platform === "darwin"
          ? [["open", [distDir]]]
          : platform === "win32"
            ? [["explorer", [distDir]]]
            : [["xdg-open", [distDir]]],
      );
    }
    if (!opened) {
      return yield* new BrowserExtensionError({
        message: "Could not open Chrome. Open chrome://extensions yourself.",
      });
    }
  });

  const invoke = Effect.fn("ChromeExtensionBridge.invoke")(function* (input: {
    readonly deviceId: string;
    readonly tool: string;
    readonly args: unknown;
    readonly timeoutMs: number;
  }) {
    const connection = live.get(input.deviceId);
    if (!connection) {
      return yield* new BrowserExtensionError({
        message: "That browser is offline. Ask the user to open Chrome with the Vixi extension.",
      });
    }
    const rpcId = ++nextRpcId;
    const callId = NodeCrypto.randomUUID();
    const deferred = yield* Deferred.make<ExtensionToolResult>();
    connection.pending.set(rpcId, deferred);
    const cancel = connection.io
      .send(jsonRpcNotification(BROWSER_EXTENSION_PROTOCOL.cancel, { call_id: callId }))
      .pipe(Effect.ignore);
    const outcome = yield* Effect.gen(function* () {
      yield* connection.io.send(
        jsonRpcRequest(rpcId, BROWSER_EXTENSION_PROTOCOL.invoke, {
          call_id: callId,
          tool: input.tool,
          args: input.args ?? {},
          timeout_s: Math.min(
            EXTENSION_MAX_TIMEOUT_S,
            Math.max(1, Math.ceil(input.timeoutMs / 1000)),
          ),
        }),
      );
      return yield* Deferred.await(deferred).pipe(
        Effect.timeoutOption(input.timeoutMs + INVOKE_GRACE_MS),
      );
    }).pipe(
      Effect.onInterrupt(() => cancel),
      Effect.ensuring(Effect.sync(() => connection.pending.delete(rpcId))),
    );
    if (Option.isNone(outcome)) {
      yield* cancel;
      return yield* new BrowserExtensionToolError({
        code: "timeout",
        message: `${input.tool} timed out after ${input.timeoutMs}ms.`,
      });
    }
    if (!outcome.value.ok) {
      const raw = outcome.value.result as {
        code?: unknown;
        message?: unknown;
        error?: { code?: unknown; message?: unknown };
      } | null;
      const failure = raw?.error ?? raw;
      return yield* new BrowserExtensionToolError({
        code: String(failure?.code ?? "tool_failed"),
        message: String(failure?.message ?? `${input.tool} failed.`),
      });
    }
    return outcome.value;
  });

  const resolveTarget = Effect.fn("ChromeExtensionBridge.resolveTarget")(function* (input: {
    readonly requestedDeviceId?: string | undefined;
    readonly requestedTab?: string | number | undefined;
  }) {
    const resolved = resolveExtensionTarget({
      devices: devices(),
      defaultDeviceId: store.defaultDeviceId,
      requestedDeviceId: input.requestedDeviceId,
      requestedTab: input.requestedTab,
    });
    switch (resolved._tag) {
      case "device": {
        const requestedTab = input.requestedTab;
        // The extension addresses tabs by id only; a URL or title nobody has open cannot be sent on.
        if (
          resolved.tabId === undefined &&
          requestedTab !== undefined &&
          asTabId(requestedTab) === undefined
        ) {
          const label =
            store.devices.find((device) => device.deviceId === resolved.deviceId)?.label ??
            "the browser";
          return yield* new BrowserExtensionError({
            message: `No open tab in ${label} matches "${requestedTab}". preview_status lists its tabs; pass a tab id.`,
          });
        }
        return resolved.tabId === undefined
          ? { deviceId: resolved.deviceId }
          : { deviceId: resolved.deviceId, tabId: resolved.tabId };
      }
      case "offline":
        return yield* new BrowserExtensionError({
          message: `${resolved.label} is offline. Ask the user to open that browser, or omit deviceId.`,
        });
      case "unknown":
        return yield* new BrowserExtensionError({
          message: `No paired browser matches "${resolved.requested}". preview_status lists paired browsers.`,
        });
      case "none":
        return null;
    }
  });

  const connectRequest = Effect.fn("ChromeExtensionBridge.connectRequest")(function* (input: {
    readonly server: string;
  }) {
    const current = yield* SubscriptionRef.get(stateRef);
    const online = current.devices.find(
      (device) => device.online && device.deviceId === current.defaultDeviceId,
    );
    if (online) {
      return {
        connected: true,
        defaultDeviceId: current.defaultDeviceId,
        pairing: null,
        install,
        message: `${online.label} is connected. Use target:"extension" on preview tools.`,
      } satisfies BrowserExtensionConnectRequest;
    }
    const nowMs = yield* Clock.currentTimeMillis;
    const active =
      pairing !== null && pairing.expiresAtMs > nowMs
        ? pairing.pairing
        : yield* createPairing(input);
    return {
      connected: false,
      defaultDeviceId: current.defaultDeviceId,
      pairing: active,
      install,
      message:
        "Showed the user a Connect Chrome card. Wait for them to install and pair the Vixi extension, then call preview_status.",
    } satisfies BrowserExtensionConnectRequest;
  });

  const downloadZip = Effect.gen(function* () {
    if (distDir === null) return null;
    const names = yield* fs.readDirectory(distDir, { recursive: true });
    const entries: Array<{ name: string; data: Uint8Array }> = [];
    for (const name of names.toSorted()) {
      const full = path.join(distDir, name);
      const info = yield* fs.stat(full);
      if (info.type !== "File") continue;
      entries.push({
        name: `vixi-browser-extension/${name.split(path.sep).join("/")}`,
        data: yield* fs.readFile(full),
      });
    }
    return buildStoredZip(entries);
  }).pipe(
    Effect.catch((cause) =>
      Effect.logWarning("browser extension zip failed", { cause }).pipe(Effect.as(null)),
    ),
    Effect.withSpan("ChromeExtensionBridge.downloadZip"),
  );

  return ChromeExtensionBridge.of({
    state: SubscriptionRef.get(stateRef),
    changes: SubscriptionRef.changes(stateRef),
    createPairing,
    cancelPairing,
    pair,
    authenticate,
    attach,
    revokeDevice,
    setDefaultDevice,
    openExtensionsPage: openExtensionsPage(),
    invoke,
    resolveTarget,
    lastTarget: (threadId) => threadTargets.get(threadId),
    rememberTarget: Effect.fn("ChromeExtensionBridge.rememberTarget")(function* (
      threadId: string,
      target: "builtin" | { readonly deviceId: string; readonly tabId?: number | undefined },
    ) {
      threadTargets.set(threadId, target === "builtin" ? "builtin" : "extension");
      const previous = extensionThreads.get(threadId);
      if (target === "builtin") {
        if (!previous) return;
        extensionThreads.delete(threadId);
        return yield* publish;
      }
      // A call without a resolved tab keeps the tab the thread was already on, in that same browser:
      // tab ids are per browser, so another device's id would name an unrelated tab.
      const tabId =
        target.tabId ?? (previous?.deviceId === target.deviceId ? previous.tabId : null);
      if (previous?.deviceId === target.deviceId && previous.tabId === tabId) return;
      extensionThreads.set(threadId, { deviceId: target.deviceId, tabId });
      return yield* publish;
    }),
    connectRequest,
    downloadZip,
    watchStream: streams.watch,
  });
});

export const layer = Layer.effect(ChromeExtensionBridge, make).pipe(
  Layer.provide(ProcessRunner.layer),
);

const decodePairRequest = Schema.decodeUnknownEffect(BrowserExtensionPairRequest);

const readSubprotocolToken = (header: string | undefined) => {
  const parts = (header ?? "").split(",").map((part) => part.trim());
  return parts[0] === BROWSER_EXTENSION_SUBPROTOCOL && parts[1] ? parts[1] : undefined;
};

const socketRoute = (bridge: ChromeExtensionBridge["Service"]) =>
  HttpRouter.add(
    "GET",
    BROWSER_EXTENSION_WS_PATH,
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      if (request.headers.upgrade?.toLowerCase() !== "websocket") {
        return HttpServerResponse.text("Upgrade Required", { status: 426 });
      }
      const token = readSubprotocolToken(request.headers["sec-websocket-protocol"]);
      const deviceId = token === undefined ? Option.none() : yield* bridge.authenticate(token);
      // ws echoes the first offered subprotocol, which is `vixi-browser`.
      yield* Effect.scoped(
        Effect.gen(function* () {
          const socket = yield* request.upgrade;
          const writer = yield* socket.writer;
          if (Option.isNone(deviceId)) {
            yield* writer.write(new Socket.CloseEvent(CLOSE_UNAUTHORIZED, "unauthorized"));
            return;
          }
          const reader = yield* socket.reader;
          const attached = yield* bridge.attach(deviceId.value, {
            send: (frame) => writer.write(frame).pipe(Effect.ignore),
            close: (code, reason) =>
              writer.write(new Socket.CloseEvent(code, reason)).pipe(Effect.ignore),
          });
          const decoder = new TextDecoder();
          yield* Effect.forever(
            Effect.flatMap(reader.pull, (frames) =>
              Effect.forEach(
                frames,
                (frame) =>
                  attached.receive(typeof frame === "string" ? frame : decoder.decode(frame)),
                { discard: true },
              ),
            ),
          ).pipe(Effect.ignore, Effect.ensuring(attached.detach));
        }),
      ).pipe(Effect.ignore);
      return HttpServerResponse.empty();
    }),
  );

const pairRoute = (bridge: ChromeExtensionBridge["Service"]) =>
  HttpRouter.add(
    "POST",
    BROWSER_EXTENSION_PAIR_PATH,
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const body = yield* request.json.pipe(Effect.flatMap(decodePairRequest), Effect.option);
      if (Option.isNone(body)) {
        return HttpServerResponse.jsonUnsafe(
          { message: "Invalid pairing request." },
          { status: 400 },
        );
      }
      return yield* bridge.pair(body.value).pipe(
        Effect.map((paired) => HttpServerResponse.jsonUnsafe(paired)),
        Effect.catchTags({
          BrowserExtensionError: (error) =>
            Effect.succeed(
              HttpServerResponse.jsonUnsafe({ message: error.message }, { status: 403 }),
            ),
        }),
      );
    }),
  );

const downloadRoute = (bridge: ChromeExtensionBridge["Service"]) =>
  HttpRouter.add(
    "GET",
    BROWSER_EXTENSION_DOWNLOAD_PATH,
    Effect.gen(function* () {
      const zip = yield* bridge.downloadZip;
      if (zip === null) return HttpServerResponse.text("Not Found", { status: 404 });
      return HttpServerResponse.uint8Array(zip, {
        contentType: "application/zip",
        headers: { "content-disposition": 'attachment; filename="vixi-browser-extension.zip"' },
      });
    }),
  );

export const routeLayer = Layer.unwrap(
  Effect.gen(function* () {
    const bridge = yield* ChromeExtensionBridge;
    return Layer.mergeAll(socketRoute(bridge), pairRoute(bridge), downloadRoute(bridge));
  }),
);
