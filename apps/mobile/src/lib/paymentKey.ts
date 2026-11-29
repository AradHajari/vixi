// The app's biometric-bound payment key (logic in paymentKeyCore.ts).
import { getRandomBytes } from "expo-crypto";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";
import { hermes } from "./hermes";
import { createPaymentKeys, type BiometricVault } from "./paymentKeyCore";
import { secretStore } from "./storage";

// iOS: Keychain item bound to the Secure Enclave with biometric access control, never synced or backed up.
// Android: AES key in the Android Keystore that needs a BIOMETRIC_STRONG prompt for every use.
const opts = (prompt?: string): SecureStore.SecureStoreOptions => ({
  requireAuthentication: true,
  authenticationPrompt: prompt,
  keychainAccessible: SecureStore.WHEN_PASSCODE_SET_THIS_DEVICE_ONLY,
});

const vault: BiometricVault = Platform.OS === "web"
  ? { available: async () => false, get: async () => null, set: async () => { throw new Error("unsupported"); }, delete: async () => undefined }
  : {
      available: async () => (await SecureStore.isAvailableAsync()) && SecureStore.canUseBiometricAuthentication(),
      get: (k, prompt) => SecureStore.getItemAsync(k, opts(prompt)),
      set: (k, v, prompt) => SecureStore.setItemAsync(k, v, opts(prompt)),
      delete: (k) => SecureStore.deleteItemAsync(k, opts()),
    };

export const paymentKey = createPaymentKeys({
  vault,
  meta: secretStore,
  random: (n) => getRandomBytes(n),
  register: (pub) => hermes.registerPaymentKey(pub),
  deviceId: () => hermes.deviceId,
});
