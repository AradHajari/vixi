import { ConnectorError, ProviderAuthError, type ApiInit, type ToolContext } from "./types";

/** Outbound HTTP for the connector broker: token endpoints and provider APIs. */

type Fetch = typeof fetch;

let fetchImpl: Fetch | undefined;

/** Test hook: route every outbound broker request through `fn` (undefined restores global fetch). */
export function setConnectorFetchForTests(fn: Fetch | undefined): void {
  fetchImpl = fn;
}

export function connectorFetch(url: string, init: RequestInit = {}, timeoutMs = 20_000): Promise<Response> {
  return (fetchImpl ?? fetch)(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(timeoutMs) });
}

const TOOL_TIMEOUT_MS = 30_000;
/** Provider bodies are cut here before they reach the model. */
const MAX_TEXT = 200_000;

function encodeBody(body: unknown, headers: Record<string, string>): BodyInit | undefined {
  if (body === undefined) return undefined;
  if (typeof body === "string" || body instanceof Uint8Array || body instanceof URLSearchParams) {
    return body as BodyInit;
  }
  headers["content-type"] ??= "application/json";
  return JSON.stringify(body);
}

function withQuery(url: string, query?: ApiInit["query"]): string {
  if (!query) return url;
  const u = new URL(url);
  for (const [k, v] of Object.entries(query)) if (v !== undefined) u.searchParams.set(k, String(v));
  return u.toString();
}

async function errorText(res: Response): Promise<string> {
  const text = (await res.text().catch(() => "")).slice(0, 600);
  try {
    const body = JSON.parse(text) as Record<string, unknown>;
    const err = body.error;
    const msg =
      (typeof err === "object" && err && "message" in err ? String((err as { message: unknown }).message) : undefined) ??
      (typeof body.message === "string" ? body.message : undefined) ??
      (typeof body.error_description === "string" ? body.error_description : undefined) ??
      (typeof err === "string" ? err : undefined);
    return msg ?? text;
  } catch {
    return text;
  }
}

/**
 * A ToolContext bound to one access token. Only the given origins may be called: a tool can never send
 * the account's token anywhere but the provider's own API.
 */
export function toolContext(token: string, origins: readonly string[], appName: string): ToolContext {
  const api = async (url: string, init: ApiInit = {}): Promise<Response> => {
    const target = withQuery(url, init.query);
    if (!origins.includes(new URL(target).origin)) {
      throw new ConnectorError("GATEWAY_ERROR", `Refusing to call ${new URL(target).origin} with a ${appName} token.`);
    }
    const headers: Record<string, string> = { accept: "application/json", ...init.headers, authorization: `Bearer ${token}` };
    const body = encodeBody(init.body, headers);
    let res: Response;
    try {
      res = await connectorFetch(target, { method: init.method ?? (body ? "POST" : "GET"), headers, body }, TOOL_TIMEOUT_MS);
    } catch (err) {
      if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")) {
        throw new ConnectorError("PROVIDER_TIMEOUT", `${appName} did not answer in time.`);
      }
      throw new ConnectorError("PROVIDER_ERROR", `${appName} could not be reached.`);
    }
    if (res.status === 401) throw new ProviderAuthError(await errorText(res));
    if (res.status === 429) {
      const retry = res.headers.get("retry-after");
      throw new ConnectorError("PROVIDER_RATE_LIMITED", `${appName} is rate limiting requests${retry ? `; retry after ${retry}s` : ""}.`);
    }
    if (res.status >= 400) {
      const detail = await errorText(res);
      throw new ConnectorError("PROVIDER_ERROR", `${appName} answered ${res.status}: ${detail || res.statusText}`, {
        hint: res.status === 403 ? `The ${appName} account may not allow this, or the connection lacks a permission; reconnecting asks again.` : undefined,
      });
    }
    return res;
  };
  return {
    api,
    async json<T>(url: string, init?: ApiInit): Promise<T> {
      const res = await api(url, init);
      if (res.status === 204) return {} as T;
      const text = await res.text();
      if (!text) return {} as T;
      try {
        return JSON.parse(text) as T;
      } catch {
        return text.slice(0, MAX_TEXT) as T;
      }
    },
  };
}

/** Text a provider returned, cut to a size the model can take. */
export function clip(text: string, max = MAX_TEXT): string {
  return text.length > max ? `${text.slice(0, max)}\n…[cut at ${max} characters]` : text;
}
