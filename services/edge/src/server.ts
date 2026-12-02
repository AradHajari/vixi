// Hermes edge composition root: HTTP server, WebSocket upgrades, housekeeping loops, and graceful drain.
import { timingSafeEqual } from "node:crypto";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { bearer } from "./auth.ts";
import { MEDIA_TOKEN_RE } from "./media-url.ts";
import { attachBusHandlers } from "./bus-handler.ts";
import { createHttpProxy, PUBLIC_LINK_PATH } from "./http-proxy.ts";
import { createClientWs } from "./ws-client.ts";
import { createTunnelWs } from "./ws-tunnel.ts";
import {
  createEdgeState,
  deviceScopeAllows,
  INSTANCE_REFRESH_CHANNEL,
  jsonLogger,
  MAX_CLIENT_WS_BUFFERED,
  Metrics,
  READY_REDIS_GRACE_MS,
  rejectUpgrade,
  REVOCATIONS_CHANNEL,
  REVOKED_SET,
  SEEN_BEAT_MS,
  sendErr,
  spreadCalls,
  TUNNEL_SWARM_EVENT_TYPE,
  type ClientConn,
  type EdgeDeps,
  type Held,
  type Logger,
} from "./state.ts";

export {
  deviceScopeAllows,
  INSTANCE_REFRESH_CHANNEL,
  jsonLogger,
  MAX_CLIENT_WS_BUFFERED,
  Metrics,
  READY_REDIS_GRACE_MS,
  REVOCATIONS_CHANNEL,
  REVOKED_SET,
  spreadCalls,
  TUNNEL_SWARM_EVENT_TYPE,
};
export type { ClientConn, EdgeDeps, Held, Logger };

export function createEdge(deps: EdgeDeps) {
  const state = createEdgeState(deps);
  const {
    config,
    bus,
    log,
    metrics,
    clientsByUser,
    clientsByDevice,
    tunnels,
    held,
    presence,
    revoked,
    runnerFence,
    eventDropLoggedAt,
    counter,
    inflight,
    devicePresence,
    limiter,
    publicIpLimiter,
    publicLinkLimiter,
    authFailLimiter,
    tunnelEventLimiter,
    tunnelEventBytes,
    syncRevoked,
    recheckTunnels,
    failHeld,
    sampleRedis,
    countSockets,
    countHeld,
    metricsText,
  } = state;

  attachBusHandlers(state);
  const { handlePassthrough, handleMediaUrl, handlePublicLink } = createHttpProxy(state);
  const { clientWss, upgradeClient, markSeen } = createClientWs(state);
  const { tunnelWss, upgradeTunnel } = createTunnelWs(state);

  function readyz(res: ServerResponse) {
    const now = Date.now();
    sampleRedis(now);
    const ok = state.redisDownSince === null || now - state.redisDownSince < READY_REDIS_GRACE_MS;
    res.writeHead(ok ? 200 : 503, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify({
      ok,
      redis: config.redisUrl ? bus.ready() : "disabled",
      ...(state.redisDownSince !== null ? { redisDownSec: Math.round((now - state.redisDownSince) / 1000) } : {}),
    }));
  }

  function healthz(res: ServerResponse, operator: boolean) {
    res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify({
      ok: true,
      redis: config.redisUrl ? bus.ready() : "disabled",
      ...(operator ? { tunnels: tunnels.size, sockets: countSockets(), held: countHeld() } : {}),
    }));
  }

  const server = http.createServer((req, res) => {
    res.setHeader("strict-transport-security", "max-age=31536000; includeSubDomains");
    res.setHeader("x-content-type-options", "nosniff");
    if (state.draining) res.setHeader("connection", "close");
    const url = req.url ?? "/";
    if (url === "/u" || url.startsWith("/u/") || url.startsWith("/u?")) {
      handlePassthrough(req, res).catch((e: Error) => { log("error", "passthrough_error", { err: e.message }); sendErr(res, 500, "invalid", "internal error"); });
      return;
    }
    const path = url.split("?")[0]!;
    const media = MEDIA_TOKEN_RE.exec(path);
    if (media) {
      handleMediaUrl(req, res, media[1]!).catch((e: Error) => { log("error", "media_url_error", { err: e.message }); sendErr(res, 500, "invalid", "internal error"); });
      return;
    }
    const link = PUBLIC_LINK_PATH.exec(path);
    if (link) {
      const inline = new URLSearchParams(url.slice(path.length + 1)).get("inline") === "1";
      handlePublicLink(req, res, link[1]!, !!link[2], inline).catch((e: Error) => { log("error", "public_link_error", { err: e.message }); sendErr(res, 500, "invalid", "internal error"); });
      return;
    }
    const operator = (() => {
      const got = bearer(req.headers.authorization) ?? "", want = config.edgeSharedSecret;
      return got.length === want.length && timingSafeEqual(Buffer.from(got), Buffer.from(want));
    })();
    if (req.method === "GET" && path === "/healthz") { res.setHeader("access-control-allow-origin", "*"); return healthz(res, operator); }
    if (req.method === "GET" && path === "/version") {
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store", "access-control-allow-origin": "*" })
        .end(JSON.stringify({ service: "edge", commit: process.env.GIT_SHA || "unknown" }));
      return;
    }
    if (req.method === "GET" && path === "/readyz") { res.setHeader("access-control-allow-origin", "*"); return readyz(res); }
    if (req.method === "GET" && path === "/metrics") {
      if (!operator) return sendErr(res, 401, "unauthorized", "metrics need the operator key");
      res.writeHead(200, { "content-type": "text/plain; version=0.0.4", "cache-control": "no-store" }).end(metricsText());
      return;
    }
    sendErr(res, 404, "not_found", "not found");
  });
  server.requestTimeout = 0; // long-lived SSE
  server.headersTimeout = 30_000;
  server.keepAliveTimeout = 65_000;

  server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on("error", () => {});
    let url: URL;
    try { url = new URL(req.url ?? "/", "http://edge"); } catch { return rejectUpgrade(socket, 400, "invalid", "bad request target"); }
    if (url.pathname === "/v1/connect") return void upgradeClient(req, socket, head).catch(() => rejectUpgrade(socket, 500, "invalid", "internal error"));
    if (url.pathname === "/v1/tunnel") return void upgradeTunnel(req, socket, head).catch(() => rejectUpgrade(socket, 500, "invalid", "internal error"));
    rejectUpgrade(socket, 404, "not_found", "not found");
  });

  const keepalive = setInterval(() => {
    for (const s of clientsByUser.values()) for (const c of s) {
      if (!c.alive) { c.ws.terminate(); continue; }
      c.alive = false;
      try { c.ws.ping(); } catch { /* closing */ }
    }
    limiter.sweep(); publicIpLimiter.sweep(); publicLinkLimiter.sweep(); authFailLimiter.sweep(); tunnelEventLimiter.sweep(); tunnelEventBytes.sweep();
    void syncRevoked();
    sampleRedis();
    const now = Date.now();
    for (const [d, exp] of revoked) if (exp < now) revoked.delete(d);
    for (const [u, f] of runnerFence) if (f.exp < now) runnerFence.delete(u);
    for (const [k, at] of eventDropLoggedAt) if (now - at >= 60_000) eventDropLoggedAt.delete(k);
  }, 30_000);
  keepalive.unref();

  const tunnelRecheck = setInterval(() => { void recheckTunnels(); }, config.tunnelRecheckMs);
  tunnelRecheck.unref();

  const seenTimers = new Set<NodeJS.Timeout>();
  const seenBeat = setInterval(() => {
    const devices = [...clientsByDevice.values()].map((s) => [...s].pop()).filter((c): c is ClientConn => !!c);
    spreadCalls(devices, SEEN_BEAT_MS * 0.75, (c) => { if (c.ws.readyState === 1) markSeen(c); }, seenTimers);
    devicePresence.beat(clientsByDevice.keys());
  }, SEEN_BEAT_MS);
  seenBeat.unref();

  return {
    server,
    metrics,
    /** Introspection for tests and the bench. */
    state: { tunnels, clientsByUser, clientsByDevice, held, presence, revoked, inflight, streams: counter.streams, devicePresence },
    syncRevoked,
    recheckTunnels,
    async listen(port = config.port, host = config.host): Promise<number> {
      await syncRevoked();
      return new Promise((resolve) => server.listen(port, host, () => resolve((server.address() as { port: number }).port)));
    },
    async close(drainMs = 0) {
      clearInterval(keepalive); clearInterval(seenBeat); clearInterval(tunnelRecheck);
      for (const t of seenTimers) clearTimeout(t);
      seenTimers.clear();
      state.draining = true;
      const stopped = new Promise<void>((r) => server.close(() => r()));
      if (drainMs > 0) {
        for (const userId of [...held.keys()]) failHeld(userId, "shutdown", 1);
        server.closeIdleConnections?.();
        const end = Date.now() + drainMs;
        const busy = () => counter.total(counter.requests) + counter.total(counter.streams) + countHeld() > 0;
        while (busy() && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
        log("info", "edge_drained", { left: counter.total(counter.requests) + counter.total(counter.streams) + countHeld() });
      }
      for (const userId of [...held.keys()]) failHeld(userId, "timeout");
      for (const t of [...tunnels.values()]) t.close(1001, "shutdown");
      for (const s of clientsByUser.values()) for (const c of s) c.ws.terminate();
      clientWss.close(); tunnelWss.close();
      server.closeAllConnections?.();
      await stopped;
      await bus.close();
      await devicePresence.close();
    },
  };
}
export type Edge = ReturnType<typeof createEdge>;
