// First-run "What Vixi can do" tips (pure): which tips apply on this device, and the stored "seen" flag.
export interface Tip { id: "siri" | "spotlight" | "scan" | "ask" | "computer"; icon: string; title: string; body: string; action?: "spotlight" | "scan" | "computers" }
export interface Env { platform: "ios" | "android" | "web"; spotlight: boolean }

export function tipsFor(env: Env): Tip[] {
  const t: Tip[] = [{ id: "ask", icon: "chatbubble-ellipses-outline", title: "Ask anything", body: "Type or hold the mic on Home. Vixi browses, plans, writes and asks before anything risky." }];
  if (env.platform === "ios") t.push({ id: "siri", icon: "mic-outline", title: "Say \"Ask Vixi AI\" to Siri", body: "Siri, Spotlight and the Action Button can send Vixi a question without opening the app first." });
  if (env.platform !== "web") t.push({ id: "scan", icon: "scan-outline", title: "Scan with the camera", body: "Scan a page or a code from the Home bar and Vixi starts from it.", action: "scan" });
  t.push({ id: "computer", icon: "laptop-outline", title: "Let Vixi use your computer", body: "Add a Mac or PC in Settings. Vixi asks on this phone before anything risky, and in Auto mode never asks for what you already allowed.", action: "computers" });
  if (env.platform === "ios" && env.spotlight) t.push({ id: "spotlight", icon: "search-outline", title: "Find chats in Spotlight", body: "Optional and off by default. Only chat titles and dates are added, and they are removed when you turn it off or sign out.", action: "spotlight" });
  return t;
}

/** Account setup (creating.tsx) offers "Continue" after this long; Vixi finishes setting up in the background. */
export const CONTINUE_AFTER_MS = 6_000;

export interface OnboardingPrefs { seen: boolean }
export const parseOnboarding = (raw: unknown): OnboardingPrefs => ({ seen: !!raw && typeof raw === "object" && (raw as { seen?: unknown }).seen === true });
