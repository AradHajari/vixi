// Haptics policy, with no native imports so it is unit-testable: the one place that decides whether and which
// feedback fires. lib/haptics.ts wires it to expo-haptics and the saved setting.
export type Kind = "select" | "light" | "medium" | "success" | "warning" | "error";
export type Backend = (kind: Kind) => void | Promise<unknown>;

export const HAPTICS_KEY = "hermes.haptics.enabled";

export function createHaptics(backend: Backend, opts: { native?: boolean; enabled?: boolean } = {}) {
  let enabled = opts.enabled ?? true;
  const native = opts.native ?? true;
  const fire = (kind: Kind) => {
    if (!native || !enabled) return;
    try { void Promise.resolve(backend(kind)).catch(() => undefined); } catch { /* haptics are best effort */ }
  };
  return {
    setEnabled: (on: boolean) => { enabled = on; },
    isEnabled: () => enabled,
    /** Selection tick: pickers, toggles, row taps. */
    tap: () => fire("select"),
    /** Message sent / hold-to-approve progress. */
    send: () => fire("light"),
    /** Hold completed, before Face ID. */
    commit: () => fire("medium"),
    /** Approved, Face ID passed, payment succeeded. */
    success: () => fire("success"),
    /** Denied, Face ID failed or cancelled, payment declined. */
    warn: () => fire("warning"),
    error: () => fire("error"),
  };
}

/** Saved value: anything but an explicit "0"/"false" means on. */
export const parseEnabled = (raw: string | null | undefined) => !(raw === "0" || raw === "false");

/** Feedback for a live payment status change; null for no change, first sight (old payments), or neutral steps. */
export function paymentFeedback(prev: string | undefined, next: string): "success" | "warn" | null {
  if (prev === undefined || prev === next) return null;
  if (next === "succeeded") return "success";
  if (next === "declined" || next === "failed") return "warn";
  return null;
}
