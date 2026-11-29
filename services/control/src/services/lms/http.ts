// Shared HTTP for LMS adapters: bearer token (refreshed once on 401), retry with backoff on 429/5xx.
import { googleDisabledMessage, googleDisabledService } from "../google-errors";
import { LmsError, type LmsProvider, type TokenProvider } from "./types";

export interface HttpOptions {
  provider: LmsProvider;
  token: TokenProvider;
  fetch?: typeof fetch;
  /** Retries after the first attempt for 429/5xx (default 4). */
  retries?: number;
  /** Backoff base in ms (default 500; doubles each retry, capped at 8 s; Retry-After wins). */
  backoffMs?: number;
  sleep?: (ms: number) => Promise<void>;
  /** Extra "retry this" test on a response (Canvas throttles with 403 "Rate Limit Exceeded"). */
  isThrottle?: (res: Response, body: string) => boolean;
  /**
   * Checked before every request and every redirect hop (a user-chosen host such as a Canvas domain: SSRF guard). Throws
   * to refuse. When set, redirects are followed by hand (re-checked; the token only goes to the original origin).
   */
  guard?: (url: string) => Promise<void>;
}

const MAX_REDIRECTS = 5;

export interface Req { method?: string; body?: unknown; headers?: Record<string, string>; redirect?: RequestRedirect }

const RETRY = new Set([429, 500, 502, 503, 504]);
const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class LmsHttp {
  private f: typeof fetch;
  constructor(private o: HttpOptions) { this.f = o.fetch ?? fetch; }

  /** Sends the request and returns the Response (any status); body already read only when retried. */
  async raw(url: string, r: Req = {}, auth = true): Promise<Response> {
    const retries = this.o.retries ?? 4;
    const sleep = this.o.sleep ?? defaultSleep;
    let refreshed = false;
    for (let attempt = 0; ; attempt++) {
      const headers: Record<string, string> = { accept: "application/json", ...r.headers };
      if (auth) headers.authorization = `Bearer ${await this.o.token(refreshed ? { force: true } : undefined)}`;
      let body: string | undefined;
      if (r.body !== undefined) { body = JSON.stringify(r.body); headers["content-type"] = "application/json"; }
      let res: Response;
      try {
        res = await this.send(url, { method: r.method ?? "GET", headers, body, redirect: r.redirect });
      } catch (e) {
        if (e instanceof LmsError) throw e; // refused by the guard: retrying cannot help
        if (attempt < retries) { await sleep(this.delay(attempt, null)); continue; }
        throw new LmsError(this.o.provider, "upstream", `Network error: ${(e as Error).message}`);
      }
      if (res.status === 401 && auth && !refreshed) { refreshed = true; await res.body?.cancel().catch(() => {}); continue; }
      let throttled = RETRY.has(res.status);
      if (!throttled && this.o.isThrottle && res.status === 403) {
        const text = await res.clone().text().catch(() => "");
        throttled = this.o.isThrottle(res, text);
      }
      if (throttled && attempt < retries) {
        await res.body?.cancel().catch(() => {});
        await sleep(this.delay(attempt, res.headers.get("retry-after")));
        continue;
      }
      return res;
    }
  }

  private async send(url: string, init: RequestInit): Promise<Response> {
    const guard = this.o.guard;
    if (!guard) return this.f(url, init);
    const follow = init.redirect !== "manual";
    const origin = new URL(url).origin;
    let u = url, cur = init;
    for (let hop = 0; ; hop++) {
      try { await guard(u); } catch (e) {
        throw new LmsError(this.o.provider, "invalid", `${(e as Error).message || "That address is not allowed"}`);
      }
      const res = await this.f(u, { ...cur, redirect: "manual" });
      const loc = follow && res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
      if (!loc) return res;
      await res.body?.cancel().catch(() => {});
      if (hop >= MAX_REDIRECTS) throw new LmsError(this.o.provider, "upstream", "Too many redirects");
      const next = new URL(loc, u);
      const headers = { ...(cur.headers as Record<string, string>) };
      if (next.origin !== origin) delete headers.authorization;
      cur = { ...cur, headers, ...(res.status === 307 || res.status === 308 ? {} : { method: "GET", body: undefined }) };
      u = next.toString();
    }
  }

  private delay(attempt: number, retryAfter: string | null) {
    const s = retryAfter != null ? Number(retryAfter) : NaN;
    if (Number.isFinite(s) && s >= 0) return Math.min(s * 1000, 60_000);
    return Math.min((this.o.backoffMs ?? 500) * 2 ** attempt, 8000);
  }

  /** JSON request; non-2xx → `onError` (provider-specific mapping) or a generic LmsError. */
  async json<T>(url: string, r: Req = {}, onError?: (res: Response, body: string) => never | void): Promise<{ data: T; res: Response }> {
    const res = await this.raw(url, r);
    const text = await res.text();
    if (!res.ok) {
      onError?.(res, text);
      throw httpError(this.o.provider, res.status, text);
    }
    return { data: (text ? JSON.parse(text) : {}) as T, res };
  }
}

export function httpError(provider: LmsProvider, status: number, body: string): LmsError {
  let msg = body.slice(0, 300);
  try {
    const j = JSON.parse(body) as { error?: { message?: string } | string; errors?: Array<{ message?: string }> | Record<string, unknown>; message?: string };
    msg = (typeof j.error === "object" ? j.error?.message : j.error)
      ?? (Array.isArray(j.errors) ? j.errors.map((e) => e.message).filter(Boolean).join("; ") : undefined) ?? j.message ?? msg;
  } catch { /* not JSON */ }
  const name = provider === "classroom" ? "Google Classroom" : "Canvas";
  if (status === 401) return new LmsError(provider, "auth", `${name} rejected the sign-in; reconnect it in Connections (${msg})`, status);
  if (status === 403 && provider === "classroom") {
    const svc = googleDisabledService(body);
    if (svc) return new LmsError(provider, "upstream", googleDisabledMessage(svc), status);
  }
  if (status === 403) return new LmsError(provider, "forbidden", `${name} refused this request: ${msg}`, status);
  if (status === 404) return new LmsError(provider, "not_found", `${name}: not found (${msg})`, status);
  if (status === 429) return new LmsError(provider, "rate_limited", `${name} is rate limiting requests; try again shortly`, status);
  if (status === 400 || status === 422) return new LmsError(provider, "invalid", `${name}: ${msg}`, status);
  return new LmsError(provider, "upstream", `${name} error ${status}: ${msg}`, status);
}

export function filenameFrom(disposition: string | null): string | null {
  if (!disposition) return null;
  const star = /filename\*=(?:UTF-8'')?([^;]+)/i.exec(disposition);
  if (star) { try { return decodeURIComponent(star[1]!.trim().replace(/^"|"$/g, "")); } catch { /* fall through */ } }
  const plain = /filename="?([^";]+)"?/i.exec(disposition);
  return plain ? plain[1]!.trim() : null;
}

const MIME_BY_EXT: Record<string, string> = {
  pdf: "application/pdf", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp",
  heic: "image/heic", txt: "text/plain", doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
};
export const mimeFromName = (name: string) =>
  MIME_BY_EXT[(/\.([a-z0-9]+)$/i.exec(name)?.[1] ?? "").toLowerCase()] ?? "application/octet-stream";
