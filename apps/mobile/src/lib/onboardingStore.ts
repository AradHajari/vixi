import { useSyncExternalStore } from "react";
import { devicePref } from "./devicePrefs";
import { parseOnboarding } from "./onboarding";

/** Stored on this device (cleared at sign-out with the rest of the account's local data). */
export const onboardingPrefs = devicePref("hermes.onboarding.v1", parseOnboarding);

let manual = false;
const ls = new Set<() => void>();
const sub = (l: () => void) => { ls.add(l); return () => ls.delete(l); };
/** Re-open from Settings. */
export const openWhatTutiCanDo = () => { manual = true; ls.forEach((l) => l()); };
export const closeWhatTutiCanDo = () => { manual = false; onboardingPrefs.set({ seen: true }); ls.forEach((l) => l()); };
export const useManualOpen = () => useSyncExternalStore(sub, () => manual, () => manual);
