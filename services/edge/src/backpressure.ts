// Back-pressure for ONE client response fed by a tunnel stream. The tunnel has no per-stream flow control, so a slow
// client is handled on its own stream: its bytes wait in the response buffer (bounded by STREAM_BUFFER_LIMIT, enforced by
// the caller) and the stream is cancelled when the client takes nothing for `stallMs`. Hands frames and every other
// stream keep flowing, because the shared tunnel socket is not paused for it.
// The one exception is a bulk download (not an event stream) that is far ahead of a client that IS still reading: the
// instance only slows down through TCP, so that stream may throttle the tunnel socket in short slices (until its buffer
// halves) instead of being cut. A client that stops reading loses the throttle with the stream after `stallMs`.
import type { ServerResponse } from "node:http";

export interface PressureOpts {
  /** Above this the response counts as backed up and is watched for progress. */
  softBytes: number;
  /** A bulk response above this throttles the tunnel socket until it is back under half of it. */
  throttleBytes: number;
  /** Backed up with no bytes taken by the client for this long: the stream is cancelled. */
  stallMs: number;
  pollMs?: number;
}
export interface PressureHooks {
  /** False for event streams: they never throttle the tunnel. */
  bulk(): boolean;
  throttle(on: boolean): void;
  /** The client stalled: cancel the tunnel stream and drop the response. */
  stalled(): void;
  /** Additional buffered bytes upstream of res (e.g. pending zlib compressor input). */
  extraBytes?(): number;
}

export class StreamPressure {
  private timer: NodeJS.Timeout | null = null;
  private throttled = false;
  private lastProgress = 0;
  private lastWritten = -1;
  private lastLen = 0;
  constructor(private res: ServerResponse, private hooks: PressureHooks, private o: PressureOpts) {}

  private buffered() {
    return this.res.writableLength + (this.hooks.extraBytes?.() ?? 0);
  }

  /** Call after each write to the response. */
  check() {
    const len = this.buffered();
    if (len <= this.o.softBytes) return;
    if (!this.throttled && len > this.o.throttleBytes && this.hooks.bulk()) { this.throttled = true; this.hooks.throttle(true); }
    if (this.timer) return;
    this.lastProgress = Date.now();
    this.lastWritten = this.res.socket?.bytesWritten ?? -1;
    this.lastLen = len;
    this.timer = setInterval(() => this.poll(), this.o.pollMs ?? 250);
    this.timer.unref();
  }

  private poll() {
    if (this.res.destroyed) return this.stop();
    const len = this.buffered();
    const written = this.res.socket?.bytesWritten ?? -1;
    if (written !== this.lastWritten || len < this.lastLen) this.lastProgress = Date.now();
    this.lastWritten = written;
    this.lastLen = len;
    if (this.throttled && len < this.o.throttleBytes / 2) { this.throttled = false; this.hooks.throttle(false); }
    if (len <= this.o.softBytes) return this.stop();
    if (Date.now() - this.lastProgress >= this.o.stallMs) { this.stop(); this.hooks.stalled(); }
  }

  /** The stream ended (any way): stop watching and release the throttle. */
  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.throttled) { this.throttled = false; this.hooks.throttle(false); }
  }
}
