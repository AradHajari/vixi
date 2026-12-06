// Settings → Auto mode (docs/AUTO-MODE.md): which risky actions Vixi may do without asking while a chat is on Auto.
// Pure helpers for the switches, and the save path: allowing something new needs the person to confirm it's them (a recent
// sign-in on this device, a passkey, the password, Google or an emailed code); control answers 403 reauth_required with the
// ways this account has (`details.methods`) otherwise.
import { AUTO_ACTIONS, AutoAllow, DEFAULT_AUTO_ALLOW, alwaysAsks, autoAllowed, loosensAutoAllow, normalizeAutoAllow, type AutoAction, type Settings } from "@hermes/protocol";

/** The saved allow-list, or the defaults when control is older than the setting (or sent something unreadable). */
export function currentAutoAllow(s: Partial<Settings> | null | undefined): AutoAllow {
  const r = AutoAllow.safeParse(s?.autoAllow);
  return r.success ? normalizeAutoAllow(r.data) : DEFAULT_AUTO_ALLOW;   // a stored `payments: true` reads as off (owner rule 2026-11-22)
}

/** One switch: shown on (and locked) while "Allow everything" is on. Paying is always off and locked: every payment is
 *  approved by the person on their own device, in Auto too (`alwaysAsks`). */
export function switchState(a: AutoAllow, k: AutoAction): { checked: boolean; disabled: boolean } {
  if (alwaysAsks(k)) return { checked: false, disabled: true };
  return { checked: autoAllowed(a, k), disabled: a.all };
}

export function withAction(a: AutoAllow, k: AutoAction, on: boolean): AutoAllow {
  return { ...a, actions: { ...a.actions, [k]: alwaysAsks(k) ? false : on } };
}

/** "Allow everything" on keeps the individual choices underneath, so turning it off again restores them. */
export function withAll(a: AutoAllow, on: boolean): AutoAllow {
  return { ...a, all: on, actions: { ...a.actions } };
}

export function allowedCount(a: AutoAllow): number {
  return AUTO_ACTIONS.filter((k) => autoAllowed(a, k)).length;
}

/** A passkey step-up assertion, the account password, or a code emailed for purpose "auto". (A Google confirmation needs no
 *  proof in the body: it counts for this device for a while, like a fresh sign-in.) */
export type AutoAllowProof = { proof: unknown } | { password: string } | { code: string };

/** The ways this account can confirm it's them, in control's order. */
export type ConfirmMethod = "passkey" | "google" | "password" | "email_code";
const METHODS: readonly ConfirmMethod[] = ["passkey", "google", "password", "email_code"];

export interface AutoAllowApi {
  /** PATCH /v1/settings with `autoAllow` (and an optional proof that the person is here). */
  patch(body: { autoAllow: AutoAllow } & Partial<{ proof: unknown; password: string; code: string }>): Promise<Settings>;
}

export type SaveResult = { ok: true; settings: Settings } | { ok: false; confirm: true; methods: ConfirmMethod[] } | { ok: false; error: unknown };

const isReauth = (e: unknown) => !!e && typeof e === "object" && (e as { code?: unknown }).code === "reauth_required";

/** The methods a 403 reauth_required offers. An older control (no `details.methods`) gets passkey + password + code. */
export function confirmMethods(e: unknown): ConfirmMethod[] {
  const raw = (e as { details?: { methods?: unknown } } | null)?.details?.methods;
  const got = Array.isArray(raw) ? METHODS.filter((m) => raw.includes(m)) : [];
  return got.length ? got : ["passkey", "password", "email_code"];
}

/** Save `next`. Allowing something new without a recent sign-in comes back as `confirm` with the ways to confirm; tightening
 *  never needs one, so its errors are plain errors. */
export async function saveAutoAllow(api: AutoAllowApi, prev: AutoAllow, next: AutoAllow, proof?: AutoAllowProof): Promise<SaveResult> {
  try {
    return { ok: true, settings: await api.patch({ autoAllow: next, ...(proof ?? {}) }) };
  } catch (e) {
    if (isReauth(e) && loosensAutoAllow(prev, next)) return { ok: false, confirm: true, methods: confirmMethods(e) };
    return { ok: false, error: e };
  }
}
