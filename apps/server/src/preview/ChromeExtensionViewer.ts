import * as NodeHttpServerRequest from "@effect/platform-node/NodeHttpServerRequest";
import { PREVIEW_STREAM_UNAVAILABLE_CLOSE_CODE } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import * as Socket from "effect/socket/Socket";

import type * as ChromeExtensionBridge from "./ChromeExtensionBridge.ts";
import type { ExtensionViewport } from "./ChromeExtensionStreams.ts";

/** Preview-stream tab ids `ext:<deviceId>` or `ext:<deviceId>:<tabId>` name a tab in the user's Chrome. */
export const EXTENSION_STREAM_TAB_PREFIX = "ext:";
const MAX_SOCKET_BUFFER_BYTES = 8 * 1024 * 1024;
const INPUT_TIMEOUT_MS = 10_000;
const textDecoder = new TextDecoder();
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

export const parseExtensionStreamTab = (tabId: string) => {
  if (!tabId.startsWith(EXTENSION_STREAM_TAB_PREFIX)) return null;
  const [deviceId, tab] = tabId.slice(EXTENSION_STREAM_TAB_PREFIX.length).split(":");
  if (!deviceId) return null;
  const tabNumber = tab === undefined || tab === "" ? undefined : Number(tab);
  return {
    deviceId,
    ...(tabNumber !== undefined && Number.isInteger(tabNumber) ? { tab: tabNumber } : {}),
  };
};

const parseMessage = (chunk: Uint8Array | string): unknown => {
  try {
    return JSON.parse(typeof chunk === "string" ? chunk : textDecoder.decode(chunk));
  } catch {
    return null;
  }
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Maps a preview viewer's input message to an extension tool call at viewport coordinates. */
export const toExtensionInput = (
  message: unknown,
  tab: number,
): { readonly tool: string; readonly args: Record<string, unknown> } | null => {
  if (!isRecord(message)) return null;
  const at = { x: Number(message.x), y: Number(message.y) };
  const tabArg = { tab: String(tab) };
  switch (message.type) {
    case "mouse": {
      // Hover moves would cost a round trip each; only drags need the pointer path.
      if (message.action === "move" && !(Number(message.buttons) > 0)) return null;
      return {
        tool: "browser.mouse",
        args: { ...tabArg, action: message.action, ...at, button: message.button ?? "left" },
      };
    }
    case "wheel":
      return {
        tool: "browser.scroll",
        args: {
          ...tabArg,
          ...at,
          dx: Number(message.deltaX) || 0,
          dy: Number(message.deltaY) || 0,
        },
      };
    case "key":
      if (message.action !== "down") return null;
      return typeof message.text === "string" && message.text.length > 0
        ? { tool: "browser.type", args: { ...tabArg, text: message.text } }
        : { tool: "browser.press", args: { ...tabArg, key: String(message.key) } };
    case "text":
      return typeof message.text === "string"
        ? { tool: "browser.type", args: { ...tabArg, text: message.text } }
        : null;
    case "navigate":
      return typeof message.url === "string"
        ? { tool: "browser.navigate", args: { ...tabArg, url: message.url } }
        : null;
    default:
      return null;
  }
};

const control = (canOperate: boolean, controller: "you" | "unclaimed") =>
  JSON.stringify({ type: "control", canOperate, controller, generation: 0, dialog: null });

/** Speaks the `/api/preview-stream/ws` wire format, fed by the extension instead of Chromium. */
export const serveExtensionViewer = Effect.fnUntraced(function* (
  bridge: ChromeExtensionBridge.ChromeExtensionBridge["Service"],
  target: {
    readonly deviceId: string;
    readonly tab?: number;
    readonly canOperate: boolean;
    readonly paused: boolean;
    readonly maxWidth: number;
    readonly quality: number;
  },
) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const transport = NodeHttpServerRequest.toIncomingMessage(request).socket;
      const socket = yield* request.upgrade;
      const reader = yield* socket.reader;
      const writer = yield* socket.writer;
      const watch = yield* bridge
        .watchStream({
          deviceId: target.deviceId,
          tab: target.tab,
          maxWidth: Math.min(target.maxWidth, 1920),
          quality: target.quality,
        })
        .pipe(Effect.result);
      if (watch._tag === "Failure") {
        const message = watch.failure.message.slice(0, 120);
        yield* writer.write(encodeJson({ type: "unavailable", message }));
        yield* writer.write(new Socket.CloseEvent(PREVIEW_STREAM_UNAVAILABLE_CLOSE_CODE, message));
        return HttpServerResponse.empty();
      }
      const stream = watch.success;
      let paused = target.paused;
      let viewport: ExtensionViewport | null = null;
      let pointerSequence = 0;
      yield* writer.write(encodeJson({ type: "frameCapSupported" }));
      yield* writer.write(control(target.canOperate, "unclaimed"));
      const inputs = yield* Queue.bounded<{ tool: string; args: Record<string, unknown> }>(32);
      // One at a time and in order, so a click's down and up arrive as pressed.
      yield* Effect.forkScoped(
        Effect.forever(
          Queue.take(inputs).pipe(
            Effect.flatMap((call) =>
              bridge
                .invoke({ deviceId: target.deviceId, ...call, timeoutMs: INPUT_TIMEOUT_MS })
                .pipe(Effect.ignore),
            ),
          ),
        ),
      );
      const sendFrames = Effect.forever(
        Effect.gen(function* () {
          const frame = yield* stream.take;
          yield* Effect.gen(function* () {
            if (paused) return;
            if (
              viewport === null ||
              viewport.width !== frame.viewport.width ||
              viewport.height !== frame.viewport.height
            ) {
              viewport = frame.viewport;
              yield* writer.write(
                encodeJson({
                  type: "viewport",
                  width: viewport.width,
                  height: viewport.height,
                }),
              );
            }
            if (frame.cursor) {
              yield* writer.write(
                encodeJson({
                  type: "pointer",
                  phase: "move",
                  ...frame.cursor,
                  sequence: ++pointerSequence,
                }),
              );
            }
            // A slow viewer drops this frame; the next one replaces it.
            if (transport.writableLength + frame.data.byteLength > MAX_SOCKET_BUFFER_BYTES) return;
            yield* writer.write(frame.data);
          }).pipe(Effect.ensuring(frame.release));
        }),
      );
      // Viewer input is frequent and shares the session span.
      const receive = Effect.fnUntraced(function* (chunk: Uint8Array | string) {
        const message = parseMessage(chunk);
        if (!isRecord(message) || message.type === "ack") return;
        if (message.type === "pause" || message.type === "resume") {
          paused = message.type === "pause";
          return;
        }
        if (!target.canOperate) return;
        if (message.type === "takeControl" || message.type === "releaseControl") {
          return yield* writer
            .write(control(true, message.type === "takeControl" ? "you" : "unclaimed"))
            .pipe(Effect.ignore);
        }
        const call = toExtensionInput(message, stream.tabId);
        if (call !== null) yield* Queue.offer(inputs, call);
      });
      const receiveInput = Effect.forever(
        reader.pull.pipe(
          Effect.flatMap((chunks) => Effect.forEach(chunks, receive, { discard: true })),
        ),
      );
      yield* Effect.raceFirst(sendFrames, receiveInput).pipe(
        Effect.catchTags({
          ExtensionStreamEnded: (ended) =>
            writer
              .write(
                new Socket.CloseEvent(
                  PREVIEW_STREAM_UNAVAILABLE_CLOSE_CODE,
                  ended.reason.slice(0, 120),
                ),
              )
              .pipe(Effect.ignore),
        }),
        Effect.ignore,
      );
      return HttpServerResponse.empty();
    }),
  ).pipe(Effect.orElseSucceed(() => HttpServerResponse.empty()));
});
