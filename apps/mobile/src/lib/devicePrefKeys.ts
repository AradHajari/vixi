// Settings that belong to this phone, not to the account: they survive sign-out and account deletion.
// Everything else in AsyncStorage (caches, chats, queue, drafts, places, Spotlight and quiet-hours choices, work) is
// account data and is removed key by key. A new key is account data unless it is listed here on purpose.
import { HAPTICS_KEY } from "./hapticsCore";

/** The chosen self-hosted server (lib/server.ts): signing out stays on it. */
export const SERVER_KEY = "vixi.server.v1";

export const DEVICE_PREF_KEYS: readonly string[] = [
  HAPTICS_KEY,
  SERVER_KEY,
  /** First-run "What Vixi can do" has been seen on this phone. */
  "hermes.onboarding.v1",
  /** Shake-to-report opt-in. */
  "hermes.shake.v1",
  /** Thinking toggle (low/medium). */
  "vixi.thinking",
];

/** The stored keys to delete: all of them except the device preferences. */
export const accountKeys = (all: readonly string[], keep: readonly string[] = DEVICE_PREF_KEYS): string[] => all.filter((k) => !keep.includes(k));
