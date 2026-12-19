import { BrowserExtensionError } from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";

export interface ExtensionViewport {
  readonly width: number;
  readonly height: number;
  readonly dpr: number;
}

/** One frame as a viewer sees it; `release` must run once, after it is written or dropped. */
export interface ExtensionStreamFrame {
  readonly data: Uint8Array;
  readonly viewport: ExtensionViewport;
  readonly cursor?: { readonly x: number; readonly y: number };
  readonly release: Effect.Effect<void>;
}

export class ExtensionStreamEnded extends Schema.TaggedError<ExtensionStreamEnded>()(
  "ExtensionStreamEnded",
  { reason: Schema.String },
) {}

export interface ExtensionStreamWatch {
  readonly tabId: number;
  readonly viewport: ExtensionViewport;
  /** The newest frame not yet taken; older ones were released unseen. */
  readonly take: Effect.Effect<ExtensionStreamFrame, ExtensionStreamEnded>;
}

export interface WatchInput {
  readonly deviceId: string;
  readonly tab?: number | undefined;
  readonly maxWidth?: number | undefined;
  readonly quality?: number | undefined;
}

interface Viewer {
  pending: ExtensionStreamFrame | null;
  readonly signal: Queue.Queue<void>;
  readonly ended: Deferred.Deferred<never, ExtensionStreamEnded>;
}

interface StartResult {
  readonly streamId: string;
  readonly tabId: number;
  readonly viewport: ExtensionViewport;
}

interface Entry {
  readonly key: string;
  readonly deviceId: string;
  readonly viewers: Set<Viewer>;
  readonly started: Deferred.Deferred<StartResult, BrowserExtensionError>;
  streamId: string | null;
}

export interface StreamTransport {
  /** A request whose result the hub needs (`stream.start`). */
  readonly request: (
    deviceId: string,
    method: string,
    params: unknown,
  ) => Effect.Effect<unknown, BrowserExtensionError>;
  /** A request whose result does not matter (`stream.stop`, `stream.ack`). */
  readonly send: (deviceId: string, method: string, params: unknown) => Effect.Effect<void>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const toViewport = (value: unknown): ExtensionViewport => {
  const record = isRecord(value) ? value : {};
  const number = (raw: unknown, fallback: number) =>
    typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? raw : fallback;
  return {
    width: number(record.width, 1280),
    height: number(record.height, 800),
    dpr: number(record.dpr, 1),
  };
};

/**
 * Streams an extension tab only while someone watches it: the first viewer of a
 * (device, tab) starts it, the last one stops it. Each viewer keeps only the newest
 * frame, and the extension's frame is acked once every viewer wrote or dropped it.
 */
export const makeStreamHub = (transport: StreamTransport) => {
  const entries = new Map<string, Entry>();
  const byStreamId = new Map<string, Entry>();

  const endEntry = Effect.fn("ChromeExtensionStreams.end")(function* (
    entry: Entry,
    reason: string,
  ) {
    if (entries.get(entry.key) === entry) entries.delete(entry.key);
    if (entry.streamId !== null) byStreamId.delete(entry.streamId);
    const error = new ExtensionStreamEnded({ reason });
    yield* Deferred.fail(entry.started, new BrowserExtensionError({ message: reason }));
    for (const viewer of entry.viewers) {
      const pending = viewer.pending;
      viewer.pending = null;
      if (pending) yield* pending.release;
      yield* Deferred.fail(viewer.ended, error);
    }
    entry.viewers.clear();
  });

  const startEntry = Effect.fnUntraced(function* (current: Entry, input: WatchInput) {
    const started = yield* transport
      .request(input.deviceId, "stream.start", {
        ...(input.tab === undefined ? {} : { tab: String(input.tab) }),
        ...(input.maxWidth === undefined ? {} : { maxWidth: input.maxWidth }),
        ...(input.quality === undefined ? {} : { quality: input.quality }),
      })
      .pipe(
        Effect.map((raw) => {
          const record = isRecord(raw) ? raw : {};
          return {
            streamId: String(record.streamId ?? ""),
            tabId: Number(record.tabId ?? input.tab ?? 0),
            viewport: toViewport(record.viewport),
          };
        }),
        Effect.tapError((error) => endEntry(current, error.message)),
      );
    // The device dropped (or the stream ended) while starting: nobody will stop it otherwise.
    if (entries.get(current.key) !== current) {
      return yield* transport.send(current.deviceId, "stream.stop", { streamId: started.streamId });
    }
    current.streamId = started.streamId;
    byStreamId.set(started.streamId, current);
    yield* Deferred.succeed(current.started, started);
    // Every viewer left while the stream was starting.
    if (current.viewers.size === 0) {
      entries.delete(current.key);
      byStreamId.delete(started.streamId);
      yield* transport.send(current.deviceId, "stream.stop", { streamId: started.streamId });
    }
  });

  const watch = Effect.fn("ChromeExtensionStreams.watch")(function* (input: WatchInput) {
    const key = `${input.deviceId}:${input.tab ?? "current"}`;
    let entry = entries.get(key);
    const first = entry === undefined;
    if (entry === undefined) {
      entry = {
        key,
        deviceId: input.deviceId,
        viewers: new Set(),
        started: yield* Deferred.make<StartResult, BrowserExtensionError>(),
        streamId: null,
      };
      entries.set(key, entry);
    }
    const current = entry;
    const viewer: Viewer = {
      pending: null,
      signal: yield* Queue.sliding<void>(1),
      ended: yield* Deferred.make<never, ExtensionStreamEnded>(),
    };
    current.viewers.add(viewer);
    yield* Effect.addFinalizer(() =>
      Effect.gen(function* () {
        current.viewers.delete(viewer);
        const pending = viewer.pending;
        viewer.pending = null;
        if (pending) yield* pending.release;
        if (current.viewers.size > 0 || entries.get(key) !== current) return;
        entries.delete(key);
        if (current.streamId !== null) {
          byStreamId.delete(current.streamId);
          yield* transport.send(current.deviceId, "stream.stop", { streamId: current.streamId });
        }
      }),
    );
    if (first) {
      // Uninterruptible: a viewer leaving mid-start must not orphan the extension's stream or leave
      // later viewers awaiting `started` forever; the finalizer stops it once start settles.
      yield* Effect.uninterruptible(startEntry(current, input));
    }
    const started = yield* Deferred.await(current.started);
    const take: Effect.Effect<ExtensionStreamFrame, ExtensionStreamEnded> = Effect.raceFirst(
      Queue.take(viewer.signal).pipe(
        Effect.flatMap(() => {
          const frame = viewer.pending;
          viewer.pending = null;
          return frame ? Effect.succeed(frame) : Effect.suspend(() => take);
        }),
      ),
      Deferred.await(viewer.ended),
    );
    return {
      tabId: started.tabId,
      viewport: started.viewport,
      take,
    } satisfies ExtensionStreamWatch;
  });

  const frame = Effect.fn("ChromeExtensionStreams.frame")(function* (
    deviceId: string,
    params: Record<string, unknown>,
  ) {
    const streamId = String(params.streamId ?? "");
    const ack = transport.send(deviceId, "stream.ack", { streamId, seq: params.seq });
    const entry = byStreamId.get(streamId);
    if (entry === undefined || entry.deviceId !== deviceId || entry.viewers.size === 0) {
      return yield* ack;
    }
    const data = new Uint8Array(
      Buffer.from(typeof params.data === "string" ? params.data : "", "base64"),
    );
    const viewport = toViewport(params.viewport);
    const cursor =
      isRecord(params.cursor) &&
      typeof params.cursor.x === "number" &&
      typeof params.cursor.y === "number"
        ? { x: params.cursor.x, y: params.cursor.y }
        : undefined;
    let holders = entry.viewers.size;
    for (const viewer of entry.viewers) {
      let released = false;
      const release = Effect.suspend(() => {
        if (released) return Effect.void;
        released = true;
        holders -= 1;
        return holders === 0 ? ack : Effect.void;
      });
      const superseded = viewer.pending;
      viewer.pending = { data, viewport, ...(cursor ? { cursor } : {}), release };
      if (superseded) yield* superseded.release;
      yield* Queue.offer(viewer.signal, undefined);
    }
  });

  const ended = (deviceId: string, params: Record<string, unknown>) =>
    Effect.suspend(() => {
      const entry = byStreamId.get(String(params.streamId ?? ""));
      return entry && entry.deviceId === deviceId
        ? endEntry(entry, typeof params.reason === "string" ? params.reason : "Stream ended.")
        : Effect.void;
    });

  const endDevice = (deviceId: string, reason: string) =>
    Effect.forEach(
      [...entries.values()].filter((entry) => entry.deviceId === deviceId),
      (entry) => endEntry(entry, reason),
      { discard: true },
    );

  return { watch, frame, ended, endDevice, size: () => entries.size };
};

export type StreamHub = ReturnType<typeof makeStreamHub>;
export type WatchStream = (
  input: WatchInput,
) => Effect.Effect<ExtensionStreamWatch, BrowserExtensionError, Scope.Scope>;
