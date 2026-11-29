// What this device keeps per server besides the sign-in: unsent messages, drafts and panels in localStorage. Switching parks
// the current server's and brings back the other's, so a message queued for one server is never sent to another and
// nothing is lost. (Tokens and the device key are separated by scopedStore.)
import { serverScope, type ServerChoice } from "@hermes/client";
import { ACCOUNT_STORAGE_PREFIXES } from "./outbox";

const PARKED = "vixi:server:";
const PREFIXES = [...ACCOUNT_STORAGE_PREFIXES, "vixi:credential-requests-handled"];

const keysOf = (store: Storage): string[] => Array.from({ length: store.length }, (_, i) => store.key(i)).filter((k): k is string => k !== null);
function move(store: Storage, from: string, to: string) {
  const v = store.getItem(from);
  if (v === null) return;
  store.removeItem(from); // first: both copies at once could pass the quota
  try { store.setItem(to, v); } catch (e) { store.setItem(from, v); throw e; }
}

export function switchAccountStorage(store: Storage, from: ServerChoice | null, to: ServerChoice | null): void {
  const park = (s: ServerChoice | null) => `${PARKED}${serverScope(s) || "cloud."}:`;
  const [out, back] = [park(from), park(to)];
  if (out === back) return;
  for (const k of keysOf(store)) if (PREFIXES.some((p) => k.startsWith(p))) move(store, k, out + k);
  for (const k of keysOf(store)) if (k.startsWith(back)) move(store, k, k.slice(back.length));
}

/** Parks and restores this device's data, then lets the host save the choice and restart. Undone if the host refuses. */
export async function chooseServer(host: { current: ServerChoice | null; choose(s: ServerChoice | null): Promise<void> }, to: ServerChoice | null, store: Storage = localStorage): Promise<void> {
  const from = host.current;
  switchAccountStorage(store, from, to);
  try { await host.choose(to); } catch (e) { switchAccountStorage(store, to, from); throw e; }
}
