// Instance/runner WebSocket tunnel lifecycle, fencing, hands relay, and tunnel event fan-out.
import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer } from "ws";
import { HANDS_ERROR, parseAccountEvent, TUNNEL_EVENT_KINDS } from "@hermes/protocol";
import { ControlError, type Control } from "./control.ts";
import { Tunnel } from "./tunnel.ts";
import {
  blankState,
  clientIp,
  isJsonRpcRequest,
  rejectUpgrade,
  RUNNER_PREFIX,
  TUNNEL_SWARM_EVENT_TYPE,
  USER_CHANNEL,
  type EdgeState,
} from "./state.ts";

export function createTunnelWs(state: EdgeState) {
  const {
    config,
    control,
    bus,
    log,
    authFailLimiter,
    tunnelEventLimiter,
    tunnelEventBytes,
    metrics,
    clientsByDevice,
    tunnels,
    held,
    wakeStartedAt,
    runnerFence,
    presence,
    eventDropLoggedAt,
    clearWake,
    dropHeld,
    watched,
    isRevoked,
    closeRunner,
    sendTo,
    broadcast,
    setPresence,
  } = state;

  const tunnelWss = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024 * 1024, perMessageDeflate: false });

  function onTunnelOpen(t: Tunnel) {
    metrics.tunnelsOpened++;
    const old = tunnels.get(t.userId);
    tunnels.set(t.userId, t);
    if (old && !old.closed) { metrics.tunnelsReplaced++; old.close(4001, "replaced"); }
    log("info", "tunnel_open", { userId: t.userId, instanceId: t.instanceId, replaced: !!old });

    const started = wakeStartedAt.get(t.userId);
    if (started !== undefined) {
      metrics.wakeLatencyMs.push(Date.now() - started);
      if (metrics.wakeLatencyMs.length > 1000) metrics.wakeLatencyMs.shift();
    }
    clearWake(t.userId);
    const hs = held.get(t.userId);
    dropHeld(t.userId);
    for (const h of hs ?? []) h.resolve(t);

    setPresence(t.userId, { ...(presence.get(t.userId) ?? blankState("running")), status: "running", wokeAt: new Date().toISOString() });
    control.tunnel(t.userId, t.instanceId, true).then(
      (s) => { if (s && tunnels.get(t.userId) === t) setPresence(t.userId, { ...s, status: "running" }); },
      (e: unknown) => log("warn", "control_tunnel_failed", { userId: t.userId, err: (e as Error).message }),
    );
  }

  function onTunnelClose(t: Tunnel, code: number, reason: string) {
    log("info", "tunnel_closed", { userId: t.userId, code, reason });
    if (reason === "dead") metrics.tunnelsDead++;
    if (tunnels.get(t.userId) !== t) return;
    tunnels.delete(t.userId);
    presence.delete(t.userId);
    control.tunnel(t.userId, t.instanceId, false).then(
      (s) => s ?? control.instance(t.userId),
      () => control.instance(t.userId),
    ).then(
      (s) => { if (!tunnels.has(t.userId) && watched(t.userId)) setPresence(t.userId, s); },
      () => { if (!tunnels.has(t.userId) && watched(t.userId)) setPresence(t.userId, blankState("asleep")); },
    );
  }

  function onTunnelHands(t: Tunnel, to: string | undefined, frame: unknown) {
    const targets = to ? [...(clientsByDevice.get(to) ?? [])].filter((c) => c.userId === t.userId && c.ws.readyState === 1) : [];
    const target = targets[targets.length - 1];
    if (target) {
      metrics.handsToDevice++;
      sendTo(target, { ch: "hands", kind: "rpc", body: frame });
      return;
    }
    metrics.handsUndeliverable++;
    if (isJsonRpcRequest(frame)) {
      t.send({ t: "hands", from: to ?? "", frame: { jsonrpc: "2.0", id: frame.id, error: { code: HANDS_ERROR.deviceOffline, message: "device_offline", data: { deviceId: to ?? null } } } });
    }
  }

  function dropTunnelEvent(t: Tunnel, reason: "kind" | "too_large" | "rate" | "invalid" | "stale_tunnel", extra: Record<string, unknown> = {}) {
    metrics.tunnelEventsDropped.set(reason, (metrics.tunnelEventsDropped.get(reason) ?? 0) + 1);
    const key = `${t.userId}:${reason}`;
    const now = Date.now();
    if (now - (eventDropLoggedAt.get(key) ?? 0) < 60_000) return;
    eventDropLoggedAt.set(key, now);
    log("warn", "tunnel_event_dropped", { userId: t.userId, reason, ...extra });
  }

  function onTunnelEvent(t: Tunnel, kind: string, body: unknown, bytes: number) {
    if (tunnels.get(t.userId) !== t) return dropTunnelEvent(t, "stale_tunnel");
    if (!(TUNNEL_EVENT_KINDS as readonly string[]).includes(kind)) return dropTunnelEvent(t, "kind", { kind: kind.slice(0, 60) });
    if (bytes > config.tunnelEventMaxBytes) return dropTunnelEvent(t, "too_large", { bytes });
    if (tunnelEventLimiter.take(t.userId) > 0 || tunnelEventBytes.take(t.userId, Date.now(), bytes) > 0) return dropTunnelEvent(t, "rate");
    const parsed = parseAccountEvent("swarm.event", body);
    if (!parsed || !TUNNEL_SWARM_EVENT_TYPE.test(parsed.event.type)) return dropTunnelEvent(t, "invalid");
    metrics.tunnelEvents++;
    const frame = { ch: "events", kind, body: parsed };
    const msg = JSON.stringify(frame);
    Promise.resolve().then(() => bus.publish(USER_CHANNEL(t.userId), msg)).catch((e: Error) => {
      log("warn", "tunnel_event_publish_failed", { userId: t.userId, err: e.message });
      broadcast(t.userId, frame);
    });
  }

  async function upgradeTunnel(req: IncomingMessage, socket: Duplex, head: Buffer) {
    const m = /^Instance\s+(.+)$/i.exec(req.headers.authorization ?? "");
    if (!m) return rejectUpgrade(socket, 401, "unauthorized", "missing instance credential");
    const ip = `tunnel:${clientIp(req)}`;
    if (authFailLimiter.empty(ip)) return rejectUpgrade(socket, 429, "rate_limited", "too many failed attempts");
    let who: Awaited<ReturnType<Control["tunnelAuth"]>>;
    try { who = await control.tunnelAuth(m[1]!.trim()); } catch (e) {
      const st = e instanceof ControlError && (e.status === 401 || e.status === 403 || e.status === 404) ? 401 : 503;
      if (st === 401) authFailLimiter.take(ip);
      return rejectUpgrade(socket, st, st === 401 ? "unauthorized" : "instance_unavailable", st === 401 ? "invalid instance credential" : "control unavailable");
    }
    if (!who?.userId) return rejectUpgrade(socket, 401, "unauthorized", "invalid instance credential");
    tunnelWss.handleUpgrade(req, socket, head, (ws) => {
      (ws as unknown as { _socket?: { setNoDelay?(b: boolean): void } })._socket?.setNoDelay?.(true);
      let t!: Tunnel;
      t = new Tunnel(ws, who.userId, who.instanceId, {
        onHands: (to, frame) => onTunnelHands(t, to, frame),
        onEvent: (kind, body, bytes) => onTunnelEvent(t, kind, body, bytes),
        onClose: onTunnelClose,
        onBadFrame: () => log("warn", "bad_tunnel_frame", { userId: who.userId }),
      }, { pingMs: config.tunnelPingMs, deadMs: config.tunnelDeadMs });
      if (typeof who.deviceId === "string") t.deviceId = who.deviceId;
      if (typeof who.gen === "number") t.gen = who.gen;
      t.tokenHash = createHash("sha256").update(m[1]!.trim()).digest("hex");
      if (t.deviceId && isRevoked(t.deviceId)) { t.close(4003, "revoked"); return; }
      if (t.instanceId.startsWith(RUNNER_PREFIX) && t.gen !== undefined) {
        const fence = runnerFence.get(t.userId);
        const cur = tunnels.get(t.userId);
        const newer = (fence && fence.exp > Date.now() && fence.gen > t.gen)
          || (cur && !cur.closed && cur.instanceId.startsWith(RUNNER_PREFIX) && cur.gen !== undefined && cur.gen > t.gen);
        if (newer) { closeRunner(t, "superseded"); return; }
      }
      onTunnelOpen(t);
    });
  }

  return { tunnelWss, upgradeTunnel };
}
