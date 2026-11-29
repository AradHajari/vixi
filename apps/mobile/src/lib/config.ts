import Constants from "expo-constants";

interface Extra { apiUrl?: string; edgeUrl?: string; e2e?: boolean; iosPush?: boolean }
const extra = (Constants.expoConfig?.extra ?? {}) as Extra;

/**
 * Vixi Cloud's hostnames come from app.config.ts `extra` (build env HERMES_API_URL / HERMES_EDGE_URL). server.ts replaces
 * them once at start when the person chose a self-hosted server: read them when needed, never copy them into a constant.
 */
export let API_URL = (extra.apiUrl ?? "").replace(/\/$/, "");
export let EDGE_URL = (extra.edgeUrl ?? "").replace(/\/$/, "");
/** This build may use plain http (only builds made for an http backend: app.config.ts ALLOW_CLEARTEXT). */
export const PLAIN_HTTP = API_URL.startsWith("http://");
export function setEndpoints(apiUrl: string, edgeUrl: string) { API_URL = apiUrl; EDGE_URL = edgeUrl; }
export const IS_E2E = !!extra.e2e;
/** This iOS build can receive push (aps-environment entitlement: HERMES_PUSH=1 builds). */
export const IOS_PUSH = !!extra.iosPush;
