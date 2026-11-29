// The app's haptics: one helper, one Settings switch (Settings › Feel). Everything calls `haptics.*` (ui.tsx and
// work/ui.tsx re-export it as `tap` / `haptic`), so the toggle covers the whole app.
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Haptics from "expo-haptics";
import { useEffect, useState } from "react";
import { Platform } from "react-native";
import { createHaptics, HAPTICS_KEY, parseEnabled, type Kind } from "./hapticsCore";

const run = (kind: Kind) => {
  switch (kind) {
    case "select": return Haptics.selectionAsync();
    case "light": return Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    case "medium": return Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    case "success": return Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    case "warning": return Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
    case "error": return Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
  }
};

export const haptics = createHaptics(run, { native: Platform.OS !== "web" });

const listeners = new Set<(on: boolean) => void>();
let loaded = false;
const load = () => {
  if (loaded) return;
  loaded = true;
  void AsyncStorage.getItem(HAPTICS_KEY).then((raw) => { const on = parseEnabled(raw); haptics.setEnabled(on); listeners.forEach((l) => l(on)); }).catch(() => undefined);
};
load();

export function setHapticsEnabled(on: boolean) {
  haptics.setEnabled(on);
  listeners.forEach((l) => l(on));
  void AsyncStorage.setItem(HAPTICS_KEY, on ? "1" : "0").catch(() => undefined);
  if (on) haptics.tap(); // let the person feel it come on
}

export function useHapticsEnabled(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(haptics.isEnabled());
  useEffect(() => { listeners.add(setOn); setOn(haptics.isEnabled()); return () => { listeners.delete(setOn); }; }, []);
  return [on, setHapticsEnabled];
}
