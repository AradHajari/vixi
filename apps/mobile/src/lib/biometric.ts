// Biometric confirmation for approvals (SPEC §8: hold-to-approve plus Face ID / fingerprint).
import * as LocalAuthentication from "expo-local-authentication";
import { Platform } from "react-native";

export type BiometricResult = { ok: true } | { ok: false; reason: "unavailable" | "no_lock" | "cancelled" | "failed"; message: string };

export async function confirmWithBiometrics(prompt: string): Promise<BiometricResult> {
  if (Platform.OS === "web") return { ok: false, reason: "unavailable", message: "Approve on your phone." };
  try {
    const level = await LocalAuthentication.getEnrolledLevelAsync();
    if (level === LocalAuthentication.SecurityLevel.NONE) {
      return { ok: false, reason: "no_lock", message: "Set a screen lock (fingerprint, face or PIN) on this phone to approve." };
    }
    const r = await LocalAuthentication.authenticateAsync({
      promptMessage: prompt,
      cancelLabel: "Cancel",
      // Biometric first; the device PIN is the platform fallback when no biometric is enrolled.
      disableDeviceFallback: false,
      biometricsSecurityLevel: "strong",
    });
    if (r.success) return { ok: true };
    const cancelled = r.error === "user_cancel" || r.error === "system_cancel" || r.error === "app_cancel";
    return { ok: false, reason: cancelled ? "cancelled" : "failed", message: cancelled ? "Cancelled." : "Couldn't confirm it's you." };
  } catch (e) {
    return { ok: false, reason: "failed", message: e instanceof Error ? e.message : "Couldn't confirm it's you." };
  }
}
