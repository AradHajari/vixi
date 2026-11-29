// Calls `onShake` when the phone is shaken (accelerometer), only while the app is in front and `enabled`.
import { Accelerometer } from "expo-sensors";
import { useEffect, useRef } from "react";
import { AppState, Platform } from "react-native";
import { createShakeDetector } from "./shake";

export function useShake(onShake: () => void, enabled: boolean) {
  const cb = useRef(onShake);
  cb.current = onShake;
  useEffect(() => {
    if (!enabled || Platform.OS === "web") return;
    const det = createShakeDetector(() => cb.current());
    let sub: { remove: () => void } | null = null;
    const start = () => {
      if (sub) return;
      det.reset();
      Accelerometer.setUpdateInterval(80);
      sub = Accelerometer.addListener(({ x, y, z }) => { det.push({ x, y, z, t: Date.now() }); });
    };
    const stop = () => { sub?.remove(); sub = null; };
    if (AppState.currentState === "active") start();
    const app = AppState.addEventListener("change", (s) => (s === "active" ? start() : stop()));
    return () => { stop(); app.remove(); };
  }, [enabled]);
}
