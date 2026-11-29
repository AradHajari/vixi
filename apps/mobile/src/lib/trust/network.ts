// Pure network helpers for the offline queue: telling "no signal" apart from a server answer, and retry timing.
import { HermesApiError } from "@hermes/client";

const NETWORK_RE = /network request failed|failed to fetch|load failed|network error|internet connection appears|offline|timed out|timeout|econnrefused|econnreset|enotfound|fetch failed|connection (was )?lost|unable to resolve host|software caused connection abort/i;

/** True when a request failed because the device could not reach the server (no signal, airplane mode, DNS), not because the server said no. */
export function isNetworkError(e: unknown): boolean {
  if (e instanceof HermesApiError) return false;
  if (e instanceof Error && e.name === "AbortError") return false;
  if (e instanceof TypeError) return true; // fetch rejects with TypeError on network failure in browsers and React Native
  const m = e instanceof Error ? e.message : typeof e === "string" ? e : "";
  return NETWORK_RE.test(m);
}

const BASE_MS = 2_000;
const MAX_MS = 60_000;
/** Wait before retry number `attempts` (1 = first retry): 2 s, 4 s, 8 s … capped at 60 s. `jitter` in [0,1) adds up to 20%. */
export function backoffMs(attempts: number, jitter = 0): number {
  const n = Math.max(1, Math.floor(attempts));
  const base = Math.min(MAX_MS, BASE_MS * 2 ** (n - 1));
  return Math.round(base * (1 + 0.2 * Math.min(Math.max(jitter, 0), 0.999)));
}
