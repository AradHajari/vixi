// Handoff: while a chat is open, publish it as an NSUserActivity so the user's Mac can pick it up (Dock/app-switcher
// icon). iOS only; a no-op on Android and web. Pure helpers are unit-tested; the native call lives in modules/phonekit.
import { PhoneKitNative } from "@hermes/phonekit";
import { useEffect } from "react";
import { Platform } from "react-native";
import { hermes } from "./hermes";

export const CHAT_ACTIVITY_TYPE = "dev.tavix.app.chat";

/** `https://app.tavix.dev/app?s=<id>`: the web app's URL for a chat. Null for a missing id or a non-https base. */
export function handoffUrl(webUrl: string | null | undefined, sessionId: string | null | undefined): string | null {
  if (!webUrl || !sessionId || sessionId === "new") return null;
  let base: URL;
  try { base = new URL(webUrl); } catch { return null; }
  if (base.protocol !== "https:") return null;
  return `${base.origin}/app?s=${encodeURIComponent(sessionId)}`;
}

let cachedWebUrl: string | null = null;
async function webUrl(): Promise<string | null> {
  if (cachedWebUrl) return cachedWebUrl;
  try { cachedWebUrl = (await hermes.config()).webUrl; } catch { /* offline: no handoff this time */ }
  return cachedWebUrl;
}

/** Publish the open chat for Handoff while the screen is mounted; withdrawn on leave. */
export function useChatHandoff(sessionId: string | null | undefined, title?: string | null) {
  useEffect(() => {
    if (Platform.OS !== "ios" || !PhoneKitNative?.setHandoff || !sessionId || sessionId === "new") return;
    let live = true;
    void webUrl().then((base) => {
      const url = handoffUrl(base, sessionId);
      if (live && url) PhoneKitNative?.setHandoff?.(CHAT_ACTIVITY_TYPE, title?.trim() || "Vixi AI chat", url, sessionId);
    });
    return () => { live = false; PhoneKitNative?.clearHandoff?.(); };
  }, [sessionId, title]);
}
