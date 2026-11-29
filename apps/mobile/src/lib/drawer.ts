// The navigation drawer's open state (components/Drawer.tsx draws it; headers open it). A tiny store so any screen's
// header can open the one drawer mounted in the root layout.
import { useSyncExternalStore } from "react";

let open = false;
const subs = new Set<() => void>();
const set = (v: boolean) => { if (v === open) return; open = v; subs.forEach((f) => f()); };
export const openDrawer = () => set(true);
export const closeDrawer = () => set(false);
export const isDrawerOpen = () => open;
export function useDrawerOpen(): boolean {
  return useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => open, () => false);
}
