// Reads the question left by the "Ask Vixi" App Intent (iOS Siri / Action Button). null everywhere else.
import { PhoneKitNative } from "@hermes/phonekit";
import { Platform } from "react-native";
import { cleanAsk } from "./ask";

export async function takePendingAsk(): Promise<string | null> {
  if (Platform.OS !== "ios") return null;
  try { return cleanAsk(await PhoneKitNative?.takePendingAsk?.()); } catch { return null; }
}
