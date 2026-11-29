// Shake-to-report state: the sheet's open/closed state, the screenshot taken just before it opened, and the shake preference.
import { Platform } from "react-native";
import Constants from "expo-constants";
import { useSyncExternalStore } from "react";
import { cacheStore } from "../storage";
import { SHAKE_DEFAULT_ON } from "../policy";
import { screenshotAllowed, type ReportEnv, type ReportScreenshot } from "./report";

interface ReportState { open: boolean; screenshot: ReportScreenshot | null; screen: string; /** Set when reporting one assistant answer. */ answerId: string | null }
let state: ReportState = { open: false, screenshot: null, screen: "/", answerId: null };
let shakeOn = SHAKE_DEFAULT_ON;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const sub = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const useReportState = () => useSyncExternalStore(sub, () => state, () => state);

const SHAKE_KEY = "hermes.shake.v1";
void cacheStore.get<boolean>(SHAKE_KEY).then((v) => { if (typeof v === "boolean") { shakeOn = v; emit(); } });
export const isShakeOn = () => shakeOn;
export const useShakePref = () => useSyncExternalStore(sub, () => shakeOn, () => shakeOn);
export function setShakePref(on: boolean) { shakeOn = on; void cacheStore.set(SHAKE_KEY, on); emit(); }

/** A screenshot of the app as it is right now (before the sheet covers it), or null where that is not possible. */
async function capture(): Promise<ReportScreenshot | null> {
  if (Platform.OS === "web") return null;
  try {
    const { captureScreen } = await import("react-native-view-shot");
    const base64 = await captureScreen({ format: "jpg", quality: 0.5, result: "base64", width: 720 });
    return base64 ? { mime: "image/jpeg", base64 } : null;
  } catch { return null; }
}

export async function openReport(screen: string) {
  if (state.open) return;
  state = { open: true, screenshot: null, screen, answerId: null };
  const shot = screenshotAllowed(screen) ? await capture() : null;   // never on sign-in, payments, pairing, approvals
  state = { ...state, screenshot: shot };
  emit();
}
/** "Report this answer": opens the sheet for one assistant message. No screenshot is taken. */
export function openAnswerReport(messageId: string, screen: string) {
  if (state.open) return;
  state = { open: true, screenshot: null, screen, answerId: messageId };
  emit();
}
export function closeReport() { state = { open: false, screenshot: null, screen: state.screen, answerId: null }; emit(); }
export function dropScreenshot() { state = { ...state, screenshot: null }; emit(); }

/** Device facts for the report: app version, model class and OS version. Never the device's name (it often holds yours). */
export function deviceFacts(): Pick<ReportEnv, "appVersion" | "build" | "platform" | "osVersion" | "device" | "locale"> {
  const c = (Platform.constants ?? {}) as Record<string, unknown>;
  const os = Platform.OS === "ios" ? "ios" : Platform.OS === "android" ? "android" : "web";
  const device = Platform.OS === "ios" ? (c.interfaceIdiom === "pad" ? "iPad" : "iPhone")
    : Platform.OS === "android" ? [c.Brand, c.Model].filter((x) => typeof x === "string").join(" ") || "Android phone" : "Browser";
  let locale: string | undefined;
  try { locale = Intl.DateTimeFormat().resolvedOptions().locale; } catch { /* ignore */ }
  return {
    appVersion: Constants.expoConfig?.version ?? "unknown", build: Constants.nativeBuildVersion ?? null, platform: os,
    osVersion: String(Platform.Version), device, locale,
  };
}
