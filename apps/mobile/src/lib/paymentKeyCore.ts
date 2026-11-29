// Biometric-bound payment key (docs/PAYMENTS.md D7/D8), platform-independent part.
//
// A separate Ed25519 key from the device (refresh) key. Its 32-byte seed lives only in storage that needs Face ID /
// fingerprint to read (expo-secure-store `requireAuthentication`: Secure Enclave-protected Keychain item on iOS, a
// BIOMETRIC_STRONG Keystore key on Android). The public key is registered once per device with
// POST /v1/devices/payment-key, which the server only allows within 10 min of signing in (403 reauth_required).
// There is deliberately no fallback to an unprotected key: if biometric storage is unavailable, payments can't be
// approved on this phone.
import { b64url, deviceKeyFromSeed, fromB64url, HermesApiError, type SecretStore } from "@hermes/client";
import { REAUTH_TEXT } from "./payments";

export const PAYMENT_KEY_SEED = "hermes.paymentKey.seed";
export const PAYMENT_KEY_META = "hermes.paymentKey.meta";

/** Biometric-protected storage for the seed. `prompt` is shown by the OS sheet. */
export interface BiometricVault {
  available(): Promise<boolean>;
  get(key: string, prompt: string): Promise<string | null>;
  set(key: string, value: string, prompt: string): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface PaymentKeyDeps {
  vault: BiometricVault;
  /** Non-biometric storage for public metadata (which device the key was registered for). */
  meta: SecretStore;
  random: (n: number) => Uint8Array;
  register: (publicKey: string) => Promise<unknown>;
  deviceId: () => string | null;
}

export type PaymentKeyErrorCode = "unavailable" | "reauth" | "cancelled" | "failed";
export class PaymentKeyError extends Error {
  constructor(public code: PaymentKeyErrorCode, message: string) { super(message); }
}

interface Meta { publicKey: string; deviceId: string }

const CANCEL_RE = /cancel|user_cancel|authentication was canceled|ERR_AUTHENTICATION.*cancel/i;
const INVALID_RE = /invalidated|permanently|KeyPermanentlyInvalidated|decrypt|could not be read|item not found/i;

export function createPaymentKeys(deps: PaymentKeyDeps) {
  const readMeta = async (): Promise<Meta | null> => {
    try {
      const raw = await deps.meta.get(PAYMENT_KEY_META);
      const m = raw ? (JSON.parse(raw) as Meta) : null;
      return m && typeof m.publicKey === "string" && typeof m.deviceId === "string" ? m : null;
    } catch { return null; }
  };

  const clear = async () => {
    await deps.vault.delete(PAYMENT_KEY_SEED).catch(() => undefined);
    await deps.meta.delete(PAYMENT_KEY_META).catch(() => undefined);
  };

  /** True when this device already has a registered payment key (no biometric prompt). */
  const isReady = async (): Promise<boolean> => {
    const m = await readMeta();
    return !!m && m.deviceId === deps.deviceId();
  };

  const assertAvailable = async () => {
    if (!(await deps.vault.available().catch(() => false))) {
      throw new PaymentKeyError("unavailable", "Turn on fingerprint or Face ID in your phone's settings to approve payments here.");
    }
  };

  /** Creates, stores (biometric prompt on Android) and registers a new key. Returns the seed for one immediate use. */
  const setup = async (prompt: string): Promise<Uint8Array> => {
    const deviceId = deps.deviceId();
    if (!deviceId) throw new PaymentKeyError("failed", "Sign in first.");
    await assertAvailable();
    const seed = deps.random(32);
    const publicKey = deviceKeyFromSeed(seed).publicKey;
    try {
      await deps.vault.set(PAYMENT_KEY_SEED, b64url(seed), prompt);
    } catch (e) {
      throw toKeyError(e);
    }
    try {
      await deps.register(publicKey);
    } catch (e) {
      await deps.vault.delete(PAYMENT_KEY_SEED).catch(() => undefined);
      if (e instanceof HermesApiError && e.status === 403 && e.code === "reauth_required") {
        throw new PaymentKeyError("reauth", REAUTH_TEXT);
      }
      throw e;
    }
    await deps.meta.set(PAYMENT_KEY_META, JSON.stringify({ publicKey, deviceId } satisfies Meta));
    return seed;
  };

  /** Ensures a registered key exists (one biometric prompt on Android when it has to be created). */
  const ensure = async (prompt: string): Promise<void> => {
    if (await isReady()) return;
    const seed = await setup(prompt);
    seed.fill(0);
  };

  /** Signs `message` after the user confirms with biometrics. Creates + registers the key on first use. */
  const sign = async (message: string, prompt: string): Promise<string> => {
    let seed: Uint8Array | null = null;
    if (await isReady()) {
      await assertAvailable();
      let raw: string | null;
      try {
        raw = await deps.vault.get(PAYMENT_KEY_SEED, prompt);
      } catch (e) {
        const ke = toKeyError(e);
        // A new fingerprint/face enrolment invalidates the Keystore key: forget it and enrol a fresh one.
        if (ke.code !== "failed" || !INVALID_RE.test(String((e as Error)?.message ?? e))) throw ke;
        raw = null;
      }
      if (raw) seed = fromB64url(raw);
      else await clear();
    }
    seed ??= await setup(prompt);
    try {
      return deviceKeyFromSeed(seed).sign(message);
    } finally {
      seed.fill(0);
    }
  };

  return { isReady, ensure, sign, clear };
}

export function toKeyError(e: unknown): PaymentKeyError {
  if (e instanceof PaymentKeyError) return e;
  const msg = e instanceof Error ? e.message : String(e);
  if (CANCEL_RE.test(msg)) return new PaymentKeyError("cancelled", "Cancelled — nothing was paid.");
  if (/no biometrics|not enrolled|none_enrolled|no hardware|unsupported|passcode not set/i.test(msg)) {
    return new PaymentKeyError("unavailable", "Turn on fingerprint or Face ID in your phone's settings to approve payments here.");
  }
  if (/lockout/i.test(msg)) return new PaymentKeyError("failed", "Too many attempts. Unlock your phone and try again.");
  return new PaymentKeyError("failed", "Couldn't confirm it's you.");
}
