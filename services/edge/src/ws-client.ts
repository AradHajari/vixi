// Client WebSocket upgrade, connection registry, message dispatch, and presence/hands routing.
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer } from "ws";
import { ClientFrame, HANDS_ERROR } from "@hermes/protocol";
import { bearer, protocolToken } from "./auth.ts";
import { armExpiry, clearExpiry, foregroundOf, handleAuthFrame, logSocketClose, logSocketOpen } from "./conn.ts";
import {
  clientIp,
  isJsonRpcRequest,
  rejectUpgrade,
  USER_CHANNEL,
  type ClientConn,
  type EdgeState,
} from "./state.ts";

export function createClientWs(state: EdgeState) {
  const {
    config,
    control,
    bus,
    log,
    verify,
    authFailLimiter,
    metrics,
    clientsByUser,
    clientsByDevice,
    tunnels,
    held,
    presence,
    devicePresence,
    isRevoked,
    sendTo,
    currentPresence,
  } = state;

  // Explicitly disable perMessageDeflate to avoid ~300 KB/connection zlib state overhead (BE-18).
  const clientWss = new WebSocketServer({
    noServer: true,
    maxPayload: 1024 * 1024,
    perMessageDeflate: false,
    handleProtocols: (protocols) => {
      const pt = protocolToken([...protocols].join(", "));
      if (pt) return pt.select;
      return protocols.has("hermes.v1") ? "hermes.v1" : false;
    },
  });

  function markSeen(c: ClientConn) {
    control.seen(c.userId, c.deviceId, false).catch((e: Error) => log("warn", "seen_failed", { err: e.message }));
  }

  function addClient(c: ClientConn) {
    metrics.socketsOpened++;
    let u = clientsByUser.get(c.userId);
    if (!u) {
      u = new Set();
      clientsByUser.set(c.userId, u);
      if (!held.has(c.userId)) bus.subscribe(USER_CHANNEL(c.userId)).catch((e: Error) => log("warn", "subscribe_failed", { err: e.message }));
    }
    u.add(c);
    let d = clientsByDevice.get(c.deviceId);
    if (!d) { d = new Set(); clientsByDevice.set(c.deviceId, d); }
    d.add(c);
    logSocketOpen(log, c, d.size);
    if (d.size === 1) devicePresence.opened(c.userId, c.deviceId);
    markSeen(c);
  }

  function removeClient(c: ClientConn, code = 1006, reason = "") {
    logSocketClose(log, metrics.socketsClosed, c, code, reason);
    const u = clientsByUser.get(c.userId);
    u?.delete(c);
    if (u && u.size === 0) {
      clientsByUser.delete(c.userId);
      if (!held.has(c.userId)) bus.unsubscribe(USER_CHANNEL(c.userId)).catch(() => {});
      if (!tunnels.has(c.userId) && !held.has(c.userId)) presence.delete(c.userId);
    }
    const d = clientsByDevice.get(c.deviceId);
    d?.delete(c);
    if (d && d.size === 0) {
      clientsByDevice.delete(c.deviceId);
      devicePresence.closed(c.userId, c.deviceId);
      const t = tunnels.get(c.userId);
      if (t) {
        metrics.handsDeviceOffline++;
        t.send({ t: "hands", from: c.deviceId, frame: { jsonrpc: "2.0", method: "device.offline", params: { deviceId: c.deviceId } } });
      }
    }
  }

  function onClientMessage(c: ClientConn, raw: string) {
    const now = Date.now();
    if (now - c.msgWindow >= 1000) { c.msgWindow = now; c.msgCount = 0; }
    if (++c.msgCount > config.socketMsgPerSec) { c.ws.close(1008, "rate_limited"); return; }
    let f: ClientFrame;
    let obj: unknown;
    try {
      obj = JSON.parse(raw);
      const r = ClientFrame.safeParse(obj);
      if (!r.success) throw new Error("invalid");
      f = r.data;
    } catch {
      const o = obj && typeof obj === "object" ? obj as { ch?: unknown; id?: unknown } : {};
      const ch = typeof o.ch === "string" && o.ch.length <= 32 ? o.ch : "rpc";
      const id = typeof o.id === "string" && o.id.length <= 200 ? { id: o.id } : {};
      sendTo(c, { ch, ...id, kind: "error", body: { code: "invalid", message: "bad frame" } });
      return;
    }
    switch (f.ch) {
      case "ping": sendTo(c, { ch: "pong", kind: "pong", ...(f.id ? { id: f.id } : {}) }); return;
      case "pong": case "push-ack": return;
      case "presence": {
        if (f.kind !== "foreground") break;
        const { foreground: fg, viewing } = foregroundOf(f.body);
        control.seen(c.userId, c.deviceId, fg, viewing).catch((e: Error) => log("warn", "seen_failed", { err: e.message }));
        return;
      }
      case "auth":
        void handleAuthFrame(c, f, { verify, isRevoked, send: (x) => sendTo(c, x) }).catch(() => {});
        return;
      case "hands": {
        const t = tunnels.get(c.userId);
        if (t && t.send({ t: "hands", from: c.deviceId, frame: f.body })) { metrics.handsToInstance++; return; }
        metrics.handsUndeliverable++;
        if (isJsonRpcRequest(f.body)) {
          sendTo(c, { ch: "hands", kind: "rpc", body: { jsonrpc: "2.0", id: f.body.id, error: { code: HANDS_ERROR.instanceUnavailable, message: "instance_unavailable" } } });
        }
        return;
      }
    }
    sendTo(c, { ch: f.ch, ...(f.id ? { id: f.id } : {}), kind: "error", body: { code: "invalid", message: `unsupported ${f.ch}/${f.kind}` } });
  }

  async function upgradeClient(req: IncomingMessage, socket: Duplex, head: Buffer) {
    const token = protocolToken(req.headers["sec-websocket-protocol"])?.token ?? bearer(req.headers.authorization);
    const p = await verify(token);
    if (!p) {
      const ip = `connect:${clientIp(req)}`;
      if (authFailLimiter.take(ip) > 0) return rejectUpgrade(socket, 429, "rate_limited", "too many failed attempts");
      return rejectUpgrade(socket, 401, "unauthorized", "missing or invalid access token");
    }
    if (isRevoked(p.deviceId)) return rejectUpgrade(socket, 401, "unauthorized", "device revoked");
    if ((config.maxSocketsPerUser > 0 && (clientsByUser.get(p.userId)?.size ?? 0) >= config.maxSocketsPerUser)
      || (config.maxSocketsPerDevice > 0 && (clientsByDevice.get(p.deviceId)?.size ?? 0) >= config.maxSocketsPerDevice)) {
      return rejectUpgrade(socket, 429, "rate_limited", "too many open connections");
    }
    clientWss.handleUpgrade(req, socket, head, (ws) => {
      if (isRevoked(p.deviceId)) { ws.close(4003, "revoked"); return; }
      const c: ClientConn = { ws, userId: p.userId, deviceId: p.deviceId, alive: true, msgWindow: Date.now(), msgCount: 0 };
      addClient(c);
      ws.on("message", (d, bin) => { if (!bin) onClientMessage(c, d.toString()); });
      ws.on("pong", () => { c.alive = true; });
      armExpiry(c, p.exp);
      ws.on("close", (code, reason) => { clearExpiry(c); removeClient(c, code, reason.toString()); });
      ws.on("error", () => {});
      currentPresence(p.userId).then((s) => sendTo(c, { ch: "presence", kind: "instance", body: { ...s, connId: c.connId } }), () => {});
    });
  }

  return { clientWss, upgradeClient, markSeen };
}
