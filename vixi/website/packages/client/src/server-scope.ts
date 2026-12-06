// Where each server's secrets live. Tokens and the device key of one server are never readable while another is chosen:
// every key is prefixed with a scope made from the exact endpoints the person confirmed. A server that later advertises
// other endpoints gets another, empty scope, so stored tokens can only go back to the endpoints that issued them.
import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex } from "@noble/hashes/utils";
import type { ServerChoice } from "./server";
import type { SecretStore } from "./keys";

/** "" for Vixi Cloud, so existing installs keep the keys they already have. Safe in SecureStore and keychain key names. */
export function serverScope(s: ServerChoice | null): string {
  if (!s) return "";
  const id = bytesToHex(sha256(new TextEncoder().encode([s.origin, s.apiUrl, s.edgeUrl].join("\n")))).slice(0, 32);
  return `srv.${id}.`;
}

/** `store` seen through a server's scope. */
export function scopedStore(store: SecretStore, server: ServerChoice | null): SecretStore {
  const p = serverScope(server);
  return p ? { get: (k) => store.get(p + k), set: (k, v) => store.set(p + k, v), delete: (k) => store.delete(p + k) } : store;
}
