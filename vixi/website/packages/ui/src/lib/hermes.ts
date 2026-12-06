"use client";
// One HermesClient per browser tab. Hostnames come only from runtime env (/config.json) + /v1/config.
import { DNS_TXT_MISSING } from "@hermes/protocol";
import { DEVICE_KEY, HermesApiError, HermesClient, invalidFields, isClientUpdateMessage, isClientUpdateRequired, loadOrCreateDeviceKey, TOKENS_KEY, type ClientConfig, type DeviceKey, type SecretStore } from "@hermes/client";
import { setEdition } from "./edition";
import { sameOriginRuntime, type PublicRuntimeConfig } from "./env";
import { brandCopy } from "./format";
import { getHost } from "../platform/host";
import { webStore } from "./store";
import { uiText } from "./ui-text";

export interface Hermes {
  client: HermesClient;
  runtime: PublicRuntimeConfig;
  /** null when the control API could not be reached. */
  config: ClientConfig | null;
}

export function webDeviceName(ua = typeof navigator !== "undefined" ? navigator.userAgent : ""): string {
  const browser = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "Browser";
  const os = /iPhone|iPad/.test(ua) ? "iOS" : /Android/.test(ua) ? "Android" : /Mac OS X/.test(ua) ? "macOS" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : "web";
  return `${browser} on ${os}`;
}

let pending: Promise<Hermes> | null = null;
/** The client as soon as it can make requests, before /v1/config answers (only when the edge URL is known up front). */
let early: Promise<HermesClient> | null = null;
let clientReady: ((c: HermesClient) => void) | null = null;

/** The web app's layout puts the runtime config in the page (`<meta name="vixi-runtime">`): one round trip less than
 *  fetching /config.json before anything else can start (sf2-perf). Other pages and old pages still fetch it. */
export function inlineRuntime(doc: Pick<Document, "querySelector"> | undefined = typeof document === "undefined" ? undefined : document): PublicRuntimeConfig | null {
  try {
    const raw = doc?.querySelector('meta[name="vixi-runtime"]')?.getAttribute("content");
    const r = raw ? (JSON.parse(raw) as PublicRuntimeConfig) : null;
    return r && typeof r.apiUrl === "string" && r.apiUrl ? r : null;
  } catch { return null; }
}

async function init(): Promise<Hermes> {
  const host = getHost();
  // The installed apps bring their own runtime (absolute hosts). A page from the website uses its own origin's /_api and
  // /_edge when the front door routes them there (sameOriginHosts): no CORS preflights (sf3-proxy).
  const runtime: PublicRuntimeConfig & { directApiUrl?: string } = host.runtime ?? sameOriginRuntime(inlineRuntime() ?? ((await fetch("/config.json", { cache: "no-store" }).then((r) => r.json())) as PublicRuntimeConfig),
    typeof location === "undefined" ? undefined : location);
  let self: HermesClient | undefined;
  const store: SecretStore = host.secrets ? await host.secrets()
    : followSignOutAcrossTabs(forgetDeviceKeyOnSignOut(await webStore()), (): HermesClient | undefined => self);
  // Installed apps keep one identity per install (their store is the OS keychain); a browser's key goes with sign-out,
  // so it is read from the store each time (another tab may have replaced it), never cached for the tab's lifetime.
  let key: Promise<DeviceKey> | null = null;
  const random = (n: number) => crypto.getRandomValues(new Uint8Array(n));
  const client = new HermesClient({
    apiUrl: runtime.apiUrl,
    edgeUrl: runtime.edgeUrl,
    ...(runtime.directApiUrl ? { directApiUrl: runtime.directApiUrl } : {}),
    store,
    deviceKey: host.secrets ? () => (key ??= loadOrCreateDeviceKey(store, random)) : serialDeviceKey(store, random),
    device: { name: host.device.name || webDeviceName(), platform: host.device.platform },
    ...(host.fetch ? { fetch: host.fetch, streamFetch: host.fetch } : {}),
    ...(host.WebSocket ? { WebSocketImpl: host.WebSocket } : {}),
  });
  self = client;
  // /v1/config and the account read (/v1/me, by getHermesClient's callers) go out together when the edge URL is known:
  // only a missing edge URL has to wait for /v1/config.
  const configP = client.config().catch(() => null);   // null: shown as "can't reach Hermes" by callers
  if (runtime.edgeUrl) { await client.restore(); clientReady?.(client); }
  const config = await configP;
  setEdition(config);
  if (!runtime.edgeUrl) {
    if (config?.edgeUrl) client.opts.edgeUrl = config.edgeUrl;
    await client.restore();
    clientReady?.(client);
  }
  return { client, runtime, config };
}

/**
 * A browser's device key is per sign-in, not per browser: signing out deletes its seed with the tokens, so the next
 * account signed in here gets a new key and the server cannot link the two accounts through one public key.
 * Only a delete that removes stored tokens takes the key: another tab following that sign-out (or any clear() while the
 * store holds no tokens) finds them gone already and must keep the key, which may by then belong to a sign-in in
 * progress (an SSO/Google start bound to it, still waiting for its callback).
 */
export function forgetDeviceKeyOnSignOut(store: SecretStore): SecretStore {
  return {
    ...store,
    get: (k) => store.get(k),
    set: (k, v) => store.set(k, v),
    delete: async (k) => {
      const signedIn = k === TOKENS_KEY && (await store.get(TOKENS_KEY).catch(() => null)) !== null;
      await store.delete(k);
      if (signedIn) await store.delete(DEVICE_KEY).catch(() => undefined);
    },
  };
}

/** The device key read fresh from `store` on every use, one load at a time (two concurrent first uses make one key). */
export function serialDeviceKey(store: SecretStore, random: (n: number) => Uint8Array): () => Promise<DeviceKey> {
  let chain: Promise<unknown> = Promise.resolve();
  return () => {
    const next = chain.then(() => loadOrCreateDeviceKey(store, random));
    chain = next.catch(() => undefined);
    return next;
  };
}

const AUTH_CHANNEL = "vixi:auth";
/**
 * Browser tabs share one token store. When one tab signs out (or its session is ended by the server), the others must follow
 * instead of showing a dead app: deleting the tokens is announced on a BroadcastChannel (IndexedDB has no change events) and,
 * for the localStorage fallback, seen through `storage` events. A tab only signs out after re-reading the store and finding
 * no tokens, so a quick sign-in again in the first tab is never undone. Installed apps have one window and their own store.
 */
function followSignOutAcrossTabs(store: SecretStore, client: () => HermesClient | undefined): SecretStore {
  if (typeof window === "undefined") return store;
  const channel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel(AUTH_CHANNEL) : null;
  const check = async () => {
    const c = client();
    if (c?.signedIn && !(await store.get(TOKENS_KEY).catch(() => "x"))) await c.clear();
  };
  channel?.addEventListener("message", (e) => { if ((e.data as { kind?: string } | null)?.kind === "signed_out") void check(); });
  window.addEventListener("storage", (e) => { if (e.key?.endsWith(TOKENS_KEY) && e.newValue === null) void check(); });
  return {
    ...store,
    get: (k) => store.get(k),
    set: (k, v) => store.set(k, v),
    delete: async (k) => {
      await store.delete(k);
      if (k === TOKENS_KEY) channel?.postMessage({ kind: "signed_out" });
    },
  };
}

export function getHermes(): Promise<Hermes> {
  if (!pending) {
    early = new Promise<HermesClient>((resolve) => { clientReady = resolve; });
    const p = init();
    pending = p.catch((e) => { pending = null; early = null; throw e; });
    // A failed init settles the early promise too (its callers then see the same error through getHermes()).
    early = Promise.race([early, p.then((h) => h.client)]);
    early.catch(() => undefined);   // seen through getHermes() too; not an unhandled rejection when nobody asked early
  }
  return pending;
}

/** The tab's client once it can make requests (signed-in state restored), without waiting for /v1/config when the edge
 *  URL is already known: the app's boot reads /v1/me in parallel with it. `getHermes()` still gives the config. */
export function getHermesClient(): Promise<HermesClient> {
  void getHermes();
  return early!;
}

/** Shown when the server needs a newer web app than the one this tab loaded (HTTP 426 client_update_required). */
export const UPDATE_TO_SIGN_IN = "Please update Vixi AI to sign in. Refresh this page to get the latest version.";
const updateToSignIn = () => uiText("errors.updateToSignIn", UPDATE_TO_SIGN_IN);
/** True for the error (or the /auth/callback?error= text) that means "refresh to update". */
export const needsUpdate = (e: unknown): boolean => isClientUpdateRequired(e) || isClientUpdateMessage(typeof e === "string" ? e : (e as { message?: unknown } | null)?.message) || (typeof e === "string" && e.startsWith("Please update Vixi AI"));

/** 403 `schools_only` from control (class routes, school orgs): the same sentence the server sends, translated. */
export const SCHOOLS_ONLY_COPY = "Classes are part of Vixi AI for schools. Contact our team to set one up for your school.";
const isSchemaRejection = (e: unknown): boolean =>
  e instanceof HermesApiError && e.code === "invalid" && Array.isArray(e.details?.fields) && invalidFields(e).length > 0;
/** True when `e` is an API error with this machine-readable code (for showing local copy instead of the server text). */
export const isApiCode = (e: unknown, code: string): boolean => e instanceof HermesApiError && e.code === code;

/** `not_verified` from domain verification: the TXT record is not visible yet (the same code also means "email not verified" for invites). */
export const isDnsTxtMissing = (e: unknown): boolean => e instanceof HermesApiError && e.code === "not_verified" && e.details?.reason === DNS_TXT_MISSING;
const DOMAIN_NOT_FOUND_YET = "We couldn't find the record yet. DNS changes can take up to an hour. Check again in a few minutes.";

export function errorMessage(e: unknown): string {
  if (isClientUpdateRequired(e)) return updateToSignIn();
  if (isDnsTxtMissing(e)) return uiText("errors.domainNotFoundYet", DOMAIN_NOT_FOUND_YET);
  if (e instanceof HermesApiError && e.code === "schools_only") return uiText("errors.schoolsOnly", SCHOOLS_ONLY_COPY);
  // A zod schema rejection from parse() ("email: Invalid email", tagged with details.fields) is developer wording: never
  // show it as is. Hand-written 400s ("job: a job description is required ...") carry no details.fields and keep their text.
  if (isSchemaRejection(e)) return uiText("errors.checkInput", "Check what you entered and try again.");
  if (e && typeof e === "object" && "message" in e) {
    const m = String((e as { message: unknown }).message);
    if (/Failed to fetch|NetworkError|Load failed/i.test(m)) return uiText("errors.cantReach", "Can't reach Vixi right now. Check your connection and try again.");
    return brandCopy(m); // server copy can still carry the internal product name
  }
  return uiText("errors.generic", "Something went wrong.");
}
