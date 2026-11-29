import { HermesClient, loadOrCreateDeviceKey, scopedStore, type DeviceKey, type SecretStore } from "@hermes/client";
import Constants from "expo-constants";
import { getRandomBytes } from "expo-crypto";
import { fetch as expoFetch } from "expo/fetch";
import { Platform } from "react-native";
import { API_URL, EDGE_URL } from "./config";
import { currentServer, serverReady } from "./server";
import { secretStore as phoneStore } from "./storage";

/** The chosen server's own secrets. Every read waits until the choice is known: no token is ever read for the wrong one. */
const store = async () => { await serverReady; return scopedStore(phoneStore, currentServer()); };
const secretStore: SecretStore = {
  get: async (k) => (await store()).get(k),
  set: async (k, v) => (await store()).set(k, v),
  delete: async (k) => (await store()).delete(k),
};

let keyPromise: Promise<DeviceKey> | null = null;
export const deviceKey = () => (keyPromise ??= loadOrCreateDeviceKey(secretStore, (n) => getRandomBytes(n)));

export const platform = Platform.OS === "ios" ? "ios" : Platform.OS === "android" ? "android" : "web";
export const deviceName = (Constants.deviceName || (platform === "ios" ? "iPhone" : platform === "android" ? "Android phone" : "Web")).slice(0, 80);

/** The one HermesClient for the app. Every API call goes through it (packages/client). */
export const hermes = new HermesClient({
  // Getters: serverReady sets them before the first token is read.
  get apiUrl() { return API_URL; },
  get edgeUrl() { return EDGE_URL; },
  store: secretStore,
  deviceKey,
  device: { name: deviceName, platform },
  // React Native's built-in fetch cannot stream response bodies; expo/fetch can (SSE chat).
  streamFetch: Platform.OS === "web" ? undefined : (expoFetch as unknown as typeof fetch),
});
