import AsyncStorage from "@react-native-async-storage/async-storage";
import type { SecretStore } from "@hermes/client";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";

/** Tokens + device key seed: Keychain (iOS) / Keystore-backed EncryptedSharedPreferences (Android). */
export const secretStore: SecretStore =
  Platform.OS === "web"
    ? {
        get: async (k) => { try { return globalThis.localStorage?.getItem(k) ?? null; } catch { return null; } },
        set: async (k, v) => { try { globalThis.localStorage?.setItem(k, v); } catch { /* private mode */ } },
        delete: async (k) => { try { globalThis.localStorage?.removeItem(k); } catch { /* ignore */ } },
      }
    : {
        // SecureStore keys allow [A-Za-z0-9._-] which our keys satisfy.
        get: (k) => SecureStore.getItemAsync(k, { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY }),
        set: (k, v) => SecureStore.setItemAsync(k, v, { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY }),
        delete: (k) => SecureStore.deleteItemAsync(k),
      };

/** Non-secret cache (sessions, instance, settings snapshots) for instant warm start. */
export const cacheStore = {
  async get<T>(key: string): Promise<T | null> {
    try {
      const raw = await AsyncStorage.getItem(key);
      return raw ? (JSON.parse(raw) as T) : null;
    } catch { return null; }
  },
  async set(key: string, value: unknown) {
    try { await AsyncStorage.setItem(key, JSON.stringify(value)); } catch { /* best effort */ }
  },
  /** Everything in AsyncStorage except `keep` (the account leaves the phone, the phone's own settings stay). */
  async clearExcept(keep: readonly string[]) {
    const all = await AsyncStorage.getAllKeys();
    const gone = all.filter((k) => !keep.includes(k));
    if (gone.length) await AsyncStorage.multiRemove(gone);
  },
  async remove(key: string) {
    try { await AsyncStorage.removeItem(key); } catch { /* ignore */ }
  },
};
