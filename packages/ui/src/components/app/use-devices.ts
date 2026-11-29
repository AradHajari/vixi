"use client";
// React side of the one device store (@hermes/client DeviceStore; AppRoot owns it and feeds it): every surface that
// shows a computer or an online dot reads from here, so they can never disagree.
import { useSyncExternalStore } from "react";
import type { DeviceStore, DeviceStoreState } from "@hermes/client";
import { useApp } from "./app-root";

export function useDeviceStore(): DeviceStore {
  return useApp().devices;
}

/** The store's state; re-renders on every change (a presence event, a refresh). */
export function useDevices(): DeviceStoreState {
  const store = useApp().devices;
  return useSyncExternalStore(store.subscribe, store.getState, store.getState);
}

/** Is this device online? The store's word when it has one, else `hint` (what the row or frame that named it said). */
export function useDeviceOnline(deviceId: string | null | undefined, hint?: boolean): boolean | undefined {
  const store = useApp().devices;
  useSyncExternalStore(store.subscribe, store.getState, store.getState);
  return store.online(deviceId) ?? hint;
}
