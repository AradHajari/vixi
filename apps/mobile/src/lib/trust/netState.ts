// Whether the phone can reach Vixi AI right now. The OS says "connected" for a Wi-Fi with no internet, so a failed
// request also flips this to offline (markOffline) and a light probe of the API flips it back (markOnline).
import * as Network from "expo-network";
import { useSyncExternalStore } from "react";
import { AppState } from "react-native";
import { API_URL } from "../config";

let online = true;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export const isOnline = () => online;
export function setOnline(v: boolean) { if (v !== online) { online = v; emit(); } }
export const markOffline = () => setOnline(false);
export const markOnline = () => setOnline(true);
export const subscribeOnline = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const useOnline = () => useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l); }; }, isOnline, isOnline);

async function probe(): Promise<boolean> {
  if (!API_URL) return true;
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), 4000);
  try { const r = await fetch(`${API_URL}/healthz`, { signal: ac.signal, cache: "no-store" }); return r.status < 500; }
  catch { return false; } finally { clearTimeout(t); }
}

/** Starts watching (call once at app start). While offline it probes every 5 s; returns a stop function. */
export function startNetWatch(): () => void {
  let stopped = false;
  const check = async () => {
    if (stopped) return;
    try {
      const s = await Network.getNetworkStateAsync();
      if (s.isInternetReachable === false || s.isConnected === false) { setOnline(false); return; }
    } catch { /* fall through to the probe */ }
    if (!online) setOnline(await probe());
  };
  const timer = setInterval(() => { if (!online && AppState.currentState === "active") void check(); }, 5000);
  const sub = Network.addNetworkStateListener((s) => {
    if (s.isConnected === false || s.isInternetReachable === false) setOnline(false);
    else if (!online) void check();
  });
  const app = AppState.addEventListener("change", (st) => { if (st === "active") void check(); });
  void check();
  return () => { stopped = true; clearInterval(timer); sub.remove(); app.remove(); };
}
