// HTTP passthrough (/u/*), signed media URLs (/m/*), public file links (/s/*), and tunnel request forwarding.
import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { edgePathAllowed, FILE_ID_RE, FILE_LINK_PREVIEWABLE_RE } from "@hermes/protocol";
import { bearer, type Principal } from "./auth.ts";
import { StreamPressure } from "./backpressure.ts";
import { compressedHeaders, compressor, pickEncoding } from "./compress.ts";
import { ControlError, type Control } from "./control.ts";
import { applyCors, preflight } from "./cors.ts";
import { MEDIA_URL_PATH, MEDIA_URL_TTL_S, signMediaUrl, verifyMediaUrl } from "./media-url.ts";
import { approvalProof, approvalProofKey } from "./approval-proof.ts";
import { ApprovalAnnotator } from "./sse-approval.ts";
import { clientIp, deviceScopeAllows, sendErr, type EdgeState } from "./state.ts";

const HOP_BY_HOP = new Set([
  "connection", "keep-alive", "proxy-authorization", "proxy-authenticate", "proxy-connection", "te", "trailer",
  "transfer-encoding", "upgrade", "host", "content-length",
]);
const STRIP_REQ = new Set(["authorization", "cookie", "origin", "referer"]);
/** The only client headers a public link request forwards to the instance (no cookies, no credentials). */
const PUBLIC_REQ = ["range", "if-range", "accept"];
export const PUBLIC_LINK_PATH = /^\/s\/([A-Za-z0-9_-]{43})(\/thumb)?$/;

interface ForwardOpts {
  headers?: Record<string, string>;
  method?: string;
  rewriteRes?: (status: number, headers: Record<string, string>) => { status: number; headers: Record<string, string> } | null;
  fail?: (status: number, code: string, message: string, extra?: Record<string, string>) => void;
  noWake?: boolean;
}

/** /m and /s serve bytes a user's sandbox chose, on the app's own origin: only media types may render, never HTML or SVG. */
const MEDIA_INLINE_RE = /^(image\/(png|jpeg|gif|webp|avif)|video\/[a-z0-9.+-]+|audio\/[a-z0-9.+-]+|application\/pdf)$/;
function confine(out: Record<string, string>, inline: RegExp | null) {
  const type = (out["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
  const show = !!inline && inline.test(type);
  if (!show) out["content-disposition"] = (out["content-disposition"] ?? "attachment").replace(/^\s*inline/i, "attachment");
  // Browser PDF viewers don't load under a CSP sandbox.
  const csp = (out["content-security-policy"] ?? "").split(";").map((d) => d.trim()).filter((d) => d && !/^sandbox\b/i.test(d));
  const policy = show && type === "application/pdf" ? csp : ["sandbox", ...(csp.length ? csp : ["default-src 'none'"])];
  if (policy.length) out["content-security-policy"] = policy.join("; ");
  else delete out["content-security-policy"];
}

export function createHttpProxy(state: EdgeState) {
  const {
    config,
    control,
    log,
    verify,
    originAllowed,
    limiter,
    publicIpLimiter,
    publicLinkLimiter,
    authFailLimiter,
    metrics,
    tunnels,
    counter,
    mediaUrlKey,
    isRevoked,
    takeInflight,
    waitForTunnel,
  } = state;
  const proofKey = approvalProofKey(config.edgeSharedSecret);

  let bodyBytesHeld = 0;
  const bodyBytesByUser = new Map<string, number>();

  function readBody(req: IncomingMessage, res: ServerResponse, userId: string): Promise<Buffer | "too_large" | "busy" | "slow"> {
    const cl = Number(req.headers["content-length"] ?? 0);
    if (cl > config.bodyLimitBytes) return Promise.resolve("too_large");
    let mine = 0;
    let released = false;
    res.once("close", () => {
      released = true;
      bodyBytesHeld -= mine;
      const left = (bodyBytesByUser.get(userId) ?? 0) - mine;
      if (left > 0) bodyBytesByUser.set(userId, left); else bodyBytesByUser.delete(userId);
      mine = 0;
    });
    const take = (b: number) => {
      if (released) return false;
      const user = bodyBytesByUser.get(userId) ?? 0;
      if (bodyBytesHeld + b > config.bodyBudgetBytes || user + b > config.bodyUserBudgetBytes) return false;
      bodyBytesHeld += b; mine += b; bodyBytesByUser.set(userId, user + b);
      return true;
    };
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let n = 0;
      let settled = false;
      let idle: NodeJS.Timeout | undefined;
      const deadline = config.bodyDeadlineMs > 0 ? setTimeout(() => finish("slow"), config.bodyDeadlineMs) : undefined;
      const arm = () => {
        if (config.bodyIdleMs <= 0) return;
        clearTimeout(idle);
        idle = setTimeout(() => finish("slow"), config.bodyIdleMs);
      };
      const onData = (chunk: Buffer) => {
        arm();
        n += chunk.length;
        if (n > config.bodyLimitBytes) return finish("too_large");
        if (!take(chunk.length)) return finish("busy");
        chunks.push(chunk);
      };
      const onEnd = () => finish(Buffer.concat(chunks));
      const onGone = () => { if (!settled) { settle(); reject(new Error("client went away")); } };
      const settle = () => {
        settled = true;
        clearTimeout(idle); clearTimeout(deadline);
        req.off("data", onData); req.off("end", onEnd); req.off("error", onGone); req.off("close", onGone);
      };
      function finish(v: Buffer | "too_large" | "busy" | "slow") {
        if (settled) return;
        settle();
        if (typeof v === "string") req.pause();
        resolve(v);
      }
      req.on("data", onData); req.once("end", onEnd); req.once("error", onGone); req.once("close", onGone);
      arm();
    });
  }

  async function mintMediaUrl(req: IncomingMessage, res: ServerResponse, p: Principal) {
    if (req.method !== "POST") return sendErr(res, 405, "invalid", "method not allowed", { allow: "POST" });
    if (p.scope) return sendErr(res, 403, "device_scope", "this device can't do that");
    const body = await readBody(req, res, p.userId).catch(() => null);
    if (body === null) return;
    if (body === "slow") { res.setHeader("connection", "close"); sendErr(res, 408, "invalid", "request body arrived too slowly"); res.once("finish", () => req.destroy()); return; }
    if (body === "busy") { res.setHeader("connection", "close"); return sendErr(res, 503, "instance_unavailable", "busy right now, try again in a moment", { "retry-after": "2" }); }
    if (!Buffer.isBuffer(body)) { res.setHeader("connection", "close"); return sendErr(res, 413, "too_large", "request body too large"); }
    let path: unknown;
    try { path = (JSON.parse(body.toString("utf8") || "{}") as { path?: unknown }).path; } catch { return sendErr(res, 400, "invalid", "invalid JSON"); }
    if (typeof path !== "string" || !MEDIA_URL_PATH.test(path)) return sendErr(res, 400, "invalid", "only a file or a download stream can be played by URL");
    const now = Math.floor(Date.now() / 1000);
    const exp = now + MEDIA_URL_TTL_S;
    const tok = signMediaUrl(mediaUrlKey, { u: p.userId, d: p.deviceId, p: path, e: exp });
    res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" })
      .end(JSON.stringify({ url: `/m/${tok}`, expiresAt: new Date(exp * 1000).toISOString() }));
  }

  async function forward(req: IncomingMessage, res: ServerResponse, p: Principal, path: string, opts: ForwardOpts = {}) {
    const fail = opts.fail ?? ((status: number, code: string, message: string, extra: Record<string, string> = {}) => sendErr(res, status, code, message, extra));
    const body = await readBody(req, res, p.userId).catch(() => null);
    if (body === null) return;
    if (body === "slow") {
      res.setHeader("connection", "close");
      fail(408, "invalid", "request body arrived too slowly");
      res.once("finish", () => req.destroy());
      return;
    }
    if (body === "busy") { res.setHeader("connection", "close"); return fail(503, "instance_unavailable", "busy right now, try again in a moment", { "retry-after": "2" }); }
    if (body === "too_large") { res.setHeader("connection", "close"); return fail(413, "too_large", "request body too large"); }

    const headers: Record<string, string> = {};
    if (opts.headers) Object.assign(headers, opts.headers);
    else for (const [k, v] of Object.entries(req.headers)) {
      if (v === undefined || HOP_BY_HOP.has(k) || STRIP_REQ.has(k) || k.startsWith("x-hermes-")) continue;
      headers[k] = Array.isArray(v) ? v.join(", ") : v;
    }
    headers["x-hermes-user"] = p.userId;
    headers["x-hermes-device"] = p.deviceId;
    // A full app session's card answer only (not a paired computer, a browser extension, a media or public link).
    if (!opts.headers && !p.scope && body.length) {
      const pathname = path.split("?", 1)[0]!;
      const proof = approvalProof(proofKey, p.userId, (opts.method ?? req.method ?? "GET").toUpperCase(), pathname, body);
      if (proof) headers["x-hermes-approval-proof"] = proof;
    }
    if (body.length) headers["content-length"] = String(body.length);

    const method = (opts.method ?? req.method ?? "GET").toUpperCase();
    const idempotent = ["GET", "HEAD", "OPTIONS"].includes(method);
    const dispatch = async (attempt: number): Promise<void> => {
      let tunnel = tunnels.get(p.userId);
      if (tunnel?.closed) tunnel = undefined;
      let wokeMs = -1;
      if (!tunnel && opts.noWake) {
        metrics.requestsAsleep++;
        if (res.headersSent) { res.destroy(); return; }
        res.writeHead(503, { "content-type": "application/json", "cache-control": "no-store" })
          .end(JSON.stringify({ ok: false, error: { code: "asleep", message: "Your Vixi is asleep." } }));
        return;
      }
      if (!tunnel) {
        metrics.requestsHeld++;
        const t0 = Date.now();
        try { tunnel = await waitForTunnel(p.userId, res); } catch (e) {
          if (res.destroyed || res.writableEnded) return;
          if ((e as Error).message === "capacity") {
            const ra = Math.min(300, Math.max(5, Math.round((e as { retryAfterSec?: number }).retryAfterSec ?? 30)));
            return fail(429, "instance_unavailable", "Vixi AI is busy right now. Your Vixi is in line and starts as soon as a spot opens up.", { "retry-after": String(ra) });
          }
          if ((e as Error).message === "shutdown") { res.setHeader("connection", "close"); return fail(503, "instance_unavailable", "restarting, try again in a moment", { "retry-after": "1" }); }
          const why = (e as Error).message === "wake_failed" ? "could not wake your Vixi" : "your Vixi did not come up in time";
          return fail(503, "instance_unavailable", why, { "retry-after": "5" });
        }
        wokeMs = Date.now() - t0;
      }
      if (res.destroyed) return;
      await tunnel.drained();
      if (res.destroyed) return;

      let id: string | null = null;
      let annotator: ApprovalAnnotator | null = null;
      let zip: ReturnType<typeof compressor> | null = null;
      let responded = false;
      let finished = false;
      const t = tunnel;
      const pressure = new StreamPressure(res, {
        bulk: () => !annotator,
        throttle: (on) => { if (id) t.throttle(id, on); },
        extraBytes: () => zip?.writableLength ?? 0,
        stalled: () => {
          if (finished) return;
          log("warn", "stream_stalled", { userId: p.userId });
          metrics.streamsStalled++; metrics.cancels++;
          t.cancel(id!); done(true); res.destroy();
        },
      }, { softBytes: 1024 * 1024, throttleBytes: Math.max(2 * 1024 * 1024, config.streamBufferLimit / 4), stallMs: config.streamStallMs });
      const headerTimer = setTimeout(() => {
        if (responded || !id) return;
        t.cancel(id);
        finished = true;
        fail(504, "instance_unavailable", "your Vixi did not respond in time");
      }, config.responseTimeoutMs);
      const done = (abort = false) => {
        finished = true;
        clearTimeout(headerTimer);
        pressure.stop();
        if (abort && zip && !zip.destroyed) zip.destroy();
      };

      id = t.open({
        onRes(status, rh) {
          if (finished || responded) return;
          responded = true;
          clearTimeout(headerTimer);
          const out: Record<string, string> = {};
          for (const [k, v] of Object.entries(rh)) {
            const lk = k.toLowerCase();
            if (HOP_BY_HOP.has(lk) || lk.startsWith("access-control-")) continue;
            out[lk] = v;
          }
          if (wokeMs >= 0) out["x-hermes-woke"] = String(wokeMs);
          if (opts.rewriteRes) {
            const r = opts.rewriteRes(status, out);
            if (!r) { done(); metrics.cancels++; t.cancel(id!); return; }
            status = r.status;
            for (const k of Object.keys(out)) delete out[k];
            Object.assign(out, r.headers);
          }
          if ((out["content-type"] ?? "").includes("text/event-stream")) {
            out["x-accel-buffering"] = "no";
            annotator = new ApprovalAnnotator();
            counter.markStream(p.userId, res);
            out["cache-control"] ??= "no-cache";
          } else {
            const len = Object.entries(rh).find(([k]) => k.toLowerCase() === "content-length")?.[1];
            const enc = pickEncoding(req.headers["accept-encoding"], method, status, { ...out, ...(len === undefined ? {} : { "content-length": len }) });
            if (enc) {
              const z = compressor(enc, Number(len));
              compressedHeaders(out, enc);
              z.on("data", (c: Buffer) => {
                if (res.destroyed) { z.destroy(); return; }
                if (!res.write(c)) {
                  z.pause();
                  res.once("drain", () => { if (!z.destroyed) z.resume(); });
                }
              });
              z.on("end", () => { if (!res.destroyed) res.end(); });
              z.on("error", () => res.destroy());
              zip = z;
            }
          }
          res.socket?.setNoDelay(true);
          res.writeHead(status, out);
          res.flushHeaders();
        },
        onData(chunk) {
          if (finished || !responded) return;
          if (res.destroyed) { done(true); metrics.cancels++; t.cancel(id!); return; }
          if (annotator) { for (const b of annotator.push(chunk)) res.write(b); } else if (zip) zip.write(chunk); else res.write(chunk);
          const buffered = res.writableLength + (zip?.writableLength ?? 0);
          if (buffered > config.streamBufferLimit) {
            log("warn", "stream_overflow", { userId: p.userId });
            metrics.cancels++;
            t.cancel(id!);
            done(true);
            res.destroy();
            return;
          }
          pressure.check();
        },
        onEnd() {
          if (finished) return;
          done();
          if (!responded) return fail(502, "instance_unavailable", "empty response from instance");
          if (annotator) for (const b of annotator.flush()) res.write(b);
          if (zip) zip.end(); else res.end();
        },
        onErr(message) {
          if (finished) return;
          done(true);
          if (!responded && idempotent && message === "tunnel closed" && attempt < 2 && !res.destroyed) {
            metrics.requestsReplayed++;
            void dispatch(attempt + 1);
            return;
          }
          if (!responded) { metrics.requests5xx++; return fail(502, "instance_unavailable", message.slice(0, 200)); }
          if (annotator && !res.destroyed) {
            for (const b of annotator.flush()) res.write(b);
            res.end(`event: stream.interrupted\ndata: {"reason":"connection_closed"}\n\n`);
            return;
          }
          zip?.destroy();
          res.destroy();
        },
      }, { method, path, headers, body });
      if (!id) { done(); return fail(503, "instance_unavailable", "tunnel unavailable", { "retry-after": "1" }); }
      res.once("close", () => {
        if (!res.writableEnded && zip && !zip.destroyed) zip.destroy();
        if (!finished) { done(true); metrics.cancels++; t.cancel(id!); }
      });
    };
    await dispatch(0);
  }

  async function handlePassthrough(req: IncomingMessage, res: ServerResponse) {
    applyCors(req, res, originAllowed);
    if (req.method === "OPTIONS") { preflight(req, res, originAllowed); return; }
    metrics.requests++;
    const why: { expired?: boolean } = {};
    const p = await verify(bearer(req.headers.authorization), why);
    if (!p) {
      const wait = why.expired ? 0 : authFailLimiter.take(`u:${clientIp(req)}`);
      if (wait > 0) return sendErr(res, 429, "rate_limited", "too many failed attempts", { "retry-after": String(Math.ceil(wait / 1000)) });
      return sendErr(res, 401, "unauthorized", "missing or invalid access token");
    }
    if (isRevoked(p.deviceId)) return sendErr(res, 401, "unauthorized", "device revoked");

    const target = req.url!.slice(2) || "/";
    if (target === "/edge/media-url") return mintMediaUrl(req, res, p);
    const q = target.indexOf("?");
    const pathname = q >= 0 ? target.slice(0, q) : target;
    let decoded: string;
    try { decoded = decodeURIComponent(pathname); } catch { return sendErr(res, 403, "forbidden", "path not allowed"); }
    if (!edgePathAllowed(target) || decoded.includes("..") || decoded.includes("\\") || pathname.includes("//")) {
      return sendErr(res, 403, "forbidden", "path not allowed");
    }
    if (p.scope && !deviceScopeAllows(p.scope, req.method ?? "GET", decoded)) return sendErr(res, 403, "device_scope", "this device can't do that");

    const wait = limiter.take(p.userId);
    if (wait > 0) return sendErr(res, 429, "rate_limited", "too many requests", { "retry-after": String(Math.ceil(wait / 1000)) });
    if (!takeInflight(p.userId, res)) return sendErr(res, 429, "rate_limited", "too many concurrent requests", { "retry-after": "1" });
    const nw = String(req.headers["x-hermes-no-wake"] ?? "").trim().toLowerCase();
    await forward(req, res, p, target, { noWake: nw === "1" || nw === "true" });
  }

  async function handleMediaUrl(req: IncomingMessage, res: ServerResponse, token: string) {
    metrics.requests++;
    const method = (req.method ?? "GET").toUpperCase();
    const hdrs = { "cache-control": "no-store", "referrer-policy": "no-referrer" };
    if (method !== "GET" && method !== "HEAD") return sendErr(res, 405, "invalid", "method not allowed", { allow: "GET, HEAD", ...hdrs });
    const c = verifyMediaUrl(mediaUrlKey, token);
    if (!c) return sendErr(res, 403, "expired", "this media link is no longer valid", hdrs);
    if (isRevoked(c.d)) return sendErr(res, 401, "unauthorized", "device revoked", hdrs);
    const p: Principal = { userId: c.u, deviceId: c.d, exp: c.e };
    const wait = limiter.take(p.userId);
    if (wait > 0) return sendErr(res, 429, "rate_limited", "too many requests", { "retry-after": String(Math.ceil(wait / 1000)), ...hdrs });
    if (!takeInflight(p.userId, res)) return sendErr(res, 429, "rate_limited", "too many concurrent requests", { "retry-after": "1", ...hdrs });
    const headers: Record<string, string> = {};
    for (const k of PUBLIC_REQ) { const v = req.headers[k]; if (typeof v === "string") headers[k] = v; }
    await forward(req, res, p, c.p, {
      headers,
      rewriteRes(status, h) {
        const out: Record<string, string> = {};
        for (const [k, v] of Object.entries(h)) if (!k.startsWith("x-hermes-") && k !== "set-cookie") out[k] = v;
        Object.assign(out, hdrs, { "cross-origin-resource-policy": "cross-origin", "x-content-type-options": "nosniff", "x-robots-tag": "noindex, nofollow" });
        confine(out, MEDIA_INLINE_RE);
        return { status, headers: out };
      },
    });
  }

  async function handlePublicLink(req: IncomingMessage, res: ServerResponse, token: string, thumb: boolean, inline: boolean) {
    metrics.publicLinkRequests++;
    const method = (req.method ?? "GET").toUpperCase();
    const html = String(req.headers.accept ?? "").includes("text/html");
    const reject = (status: number, code: string, message: string, extra: Record<string, string> = {}) => {
      metrics.publicLinkRejected++;
      sendErr(res, status, code, message, { "cache-control": "no-store", "referrer-policy": "no-referrer", ...extra });
    };
    const toPage = (url: string) => {
      metrics.publicLinkRejected++;
      if (res.headersSent) return void res.destroy();
      res.writeHead(303, { location: url, "cache-control": "no-store", "referrer-policy": "no-referrer" }).end();
    };
    if (method !== "GET" && method !== "HEAD") return reject(405, "invalid", "method not allowed", { allow: "GET, HEAD" });

    const ip = clientIp(req);
    const tokKey = createHash("sha256").update(token).digest("hex").slice(0, 16);
    const wait = Math.max(publicIpLimiter.take(`ip:${ip}`), publicLinkLimiter.take(`tok:${tokKey}`));
    if (wait > 0) return reject(429, "rate_limited", "Too many requests. Try again in a minute.", { "retry-after": String(Math.ceil(wait / 1000)) });

    const range = typeof req.headers.range === "string" ? req.headers.range.trim() : "";
    const count = method === "GET" && !thumb && !inline && (!range || range.startsWith("bytes=0-"));
    let link: Awaited<ReturnType<Control["fileLink"]>>;
    try { link = await control.fileLink(token, false); } catch (e) {
      if (e instanceof ControlError && (e.status === 404 || e.status === 410)) {
        const err = (e.body as { error?: { code?: string; details?: { pageUrl?: string } } } | undefined)?.error;
        if (html && err?.details?.pageUrl) return toPage(err.details.pageUrl);
        return reject(e.status, err?.code ?? (e.status === 410 ? "expired" : "not_found"), "This link isn't available.");
      }
      log("warn", "file_link_resolve_failed", { err: (e as Error).message });
      return reject(503, "instance_unavailable", "Couldn't load this file. Try again in a moment.", { "retry-after": "5" });
    }
    if (!FILE_ID_RE.test(link.fileId)) return reject(404, "not_found", "This link isn't available.");
    const unavailable = (status: number, code: string, message: string, extra: Record<string, string> = {}) =>
      html ? toPage(`${link.pageUrl}?e=unavailable`) : reject(status, code, message, extra);

    const p: Principal = { userId: link.userId, deviceId: `link:${link.linkId}`, exp: null };
    if (!takeInflight(p.userId, res)) return unavailable(429, "rate_limited", "Too many requests. Try again in a minute.", { "retry-after": "1" });

    const headers: Record<string, string> = {};
    for (const k of PUBLIC_REQ) { const v = req.headers[k]; if (typeof v === "string") headers[k] = v; }
    const path = `/hermes-cloud/files/${link.fileId}${thumb ? "/thumb" : ""}?download=${inline || thumb ? 0 : 1}`;
    await forward(req, res, p, path, {
      headers,
      method: thumb ? "GET" : method,
      fail: unavailable,
      rewriteRes(status, h) {
        if (status === 404) {
          if (html) { toPage(link.pageUrl); return null; }
          reject(410, "revoked", "This link isn't available.");
          return null;
        }
        if (status >= 500) { unavailable(503, "instance_unavailable", "Couldn't load this file. Try again in a moment.", { "retry-after": "5" }); return null; }
        const out: Record<string, string> = {};
        for (const [k, v] of Object.entries(h)) if (!k.startsWith("x-hermes-") && k !== "set-cookie") out[k] = v;
        out["cache-control"] = "no-store";
        out["referrer-policy"] = "no-referrer";
        out["x-robots-tag"] = "noindex, nofollow";
        out["cross-origin-resource-policy"] = "cross-origin";
        out["x-content-type-options"] = "nosniff";
        confine(out, inline ? FILE_LINK_PREVIEWABLE_RE : null);
        if (count && status >= 200 && status < 300) {
          res.once("finish", () => { control.fileLink(token, true).catch((e) => log("warn", "file_link_count_failed", { err: (e as Error).message })); });
        }
        return { status, headers: out };
      },
    });
  }

  return { handlePassthrough, handleMediaUrl, handlePublicLink, forward };
}
