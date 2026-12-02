// One instance tunnel: a WebSocket from a user's Hermes container, multiplexing HTTP streams.
import type { Socket } from "node:net";
import type { WebSocket } from "ws";
import { TunnelFrame } from "@hermes/protocol";

export interface StreamSink {
  onRes(status: number, headers: Record<string, string>): void;
  onData(chunk: Buffer): void;
  onEnd(): void;
  onErr(message: string): void;
}

export interface TunnelEvents {
  onHands(to: string | undefined, frame: unknown): void;
  /** `{t:"event"}` (SWARM.md §14.2): an account event for this tunnel's user; `bytes` = the raw frame's size in UTF-8 bytes. */
  onEvent?(kind: string, body: unknown, bytes: number): void;
  onClose(t: Tunnel, code: number, reason: string): void;
  onBadFrame?(raw: string): void;
}

export class Tunnel {
  readonly connectedAt = Date.now();
  private streams = new Map<string, StreamSink>();
  private seq = 0;
  private lastSeen = Date.now();
  private pingTimer: NodeJS.Timeout;
  private pausedBy = new Set<string>();
  closed = false;
  /** A computer's runner tunnel (`runner:` instanceId): the device holding it and its claim generation (control's runnerGen). */
  deviceId?: string;
  gen?: number;
  /** sha256 (hex) of the instance token it connected with: control re-checks it (state.ts recheckTunnels). */
  tokenHash?: string;

  constructor(
    readonly ws: WebSocket,
    readonly userId: string,
    readonly instanceId: string,
    private ev: TunnelEvents,
    private opts: { pingMs: number; deadMs: number },
  ) {
    ws.on("message", (data, isBinary) => {
      this.lastSeen = Date.now();
      if (isBinary) return;
      this.onFrame(data.toString());
    });
    ws.on("pong", () => { this.lastSeen = Date.now(); });
    ws.on("close", (code, reason) => this.shutdown(code, reason.toString()));
    ws.on("error", () => { /* close follows */ });
    this.pingTimer = setInterval(() => this.tick(), Math.max(50, Math.min(opts.pingMs, opts.deadMs / 3)));
    this.pingTimer.unref();
  }

  get inflight() { return this.streams.size; }

  private tick() {
    const now = Date.now();
    if (now - this.lastSeen > this.opts.deadMs) {
      this.ws.terminate();
      this.shutdown(1006, "dead");
      return;
    }
    // One keepalive per direction: the instance already sends its own {t:"ping"} every 15 s (answered in onFrame), and
    // any frame from it proves the line is alive. Probe with a WebSocket ping only once it has been quiet for pingMs.
    if (now - this.lastSeen >= this.opts.pingMs && now - this.lastPingSent >= this.opts.pingMs) {
      this.lastPingSent = now;
      try { this.ws.ping(); } catch { /* closing */ }
    }
  }
  private lastPingSent = Date.now();

  private onFrame(raw: string) {
    let parsed: unknown;
    try { parsed = JSON.parse(raw); } catch { this.ev.onBadFrame?.(raw); return; }
    const r = TunnelFrame.safeParse(parsed);
    if (!r.success) { this.ev.onBadFrame?.(raw); return; }
    const f = r.data;
    switch (f.t) {
      case "ping": this.send({ t: "pong" }); return;
      case "pong": return;
      case "hands": this.ev.onHands(f.to, f.frame); return;
      case "event": this.ev.onEvent?.(f.kind, f.body, Buffer.byteLength(raw)); return;
      case "res": this.streams.get(f.id)?.onRes(f.status, f.headers); return;
      case "data": this.streams.get(f.id)?.onData(Buffer.from(f.b64, "base64")); return;
      case "end": { const s = this.streams.get(f.id); this.release(f.id); s?.onEnd(); return; }
      case "err": { const s = this.streams.get(f.id); this.release(f.id); s?.onErr(f.message); return; }
      default: this.ev.onBadFrame?.(raw); // req/cancel are edge→instance only
    }
  }

  send(frame: TunnelFrame): boolean {
    if (this.closed || this.ws.readyState !== 1) return false;
    this.ws.send(JSON.stringify(frame));
    return true;
  }

  /** Waits until the socket's outgoing buffer is below `limit` bytes. */
  async drained(limit = 4 * 1024 * 1024): Promise<void> {
    while (!this.closed && this.ws.bufferedAmount > limit) await new Promise((r) => setTimeout(r, 5));
  }

  open(sink: StreamSink, req: { method: string; path: string; headers: Record<string, string>; body?: Buffer }): string | null {
    const id = (++this.seq).toString(36);
    this.streams.set(id, sink);
    const ok = this.send({ t: "req", id, method: req.method, path: req.path, headers: req.headers, ...(req.body && req.body.length ? { body: req.body.toString("base64") } : {}) });
    if (!ok) { this.streams.delete(id); return null; }
    return id;
  }

  cancel(id: string) {
    if (!this.streams.has(id)) return;
    this.release(id);
    this.send({ t: "cancel", id });
  }

  /**
   * Bulk-download flow control only (backpressure.ts): the tunnel has no per-stream window, so a large download that is
   * far ahead of a client that is still reading slows the instance through TCP for a short slice. Event streams and
   * stalled clients never use this; they are buffered and cancelled per stream, so hands frames are not held up by them.
   */
  throttle(id: string, on: boolean) {
    if (on) {
      if (this.closed || !this.streams.has(id) || this.pausedBy.has(id)) return;
      this.pausedBy.add(id);
      if (this.pausedBy.size === 1) this.socket()?.pause();
    } else {
      if (!this.pausedBy.delete(id)) return;
      if (this.pausedBy.size === 0) this.socket()?.resume();
    }
  }
  get throttled() { return this.pausedBy.size > 0; }

  private release(id: string) {
    this.streams.delete(id);
    this.throttle(id, false);
  }

  private socket(): Socket | undefined {
    return (this.ws as unknown as { _socket?: Socket })._socket;
  }

  close(code: number, reason: string) {
    try { this.ws.close(code, reason); } catch { /* ignore */ }
    // Do not wait for the close handshake: a replaced or dead tunnel must stop routing now.
    setTimeout(() => { try { this.ws.terminate(); } catch { /* ignore */ } }, 2000).unref();
    this.shutdown(code, reason);
  }

  private shutdown(code: number, reason: string) {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.pingTimer);
    const streams = [...this.streams.values()];
    this.streams.clear();
    this.pausedBy.clear();
    for (const s of streams) s.onErr("tunnel closed");
    this.ev.onClose(this, code, reason);
  }
}
