import { Capacitor } from '@capacitor/core'
import { BiometryType, NativeBiometric } from '@capgo/capacitor-native-biometric'

export interface BiometricInfo {
  available: boolean
  /** "Face ID", "Touch ID", "fingerprint" … for button labels. */
  label: string
}

function labelFor(type: BiometryType): string {
  switch (type) {
    case BiometryType.FACE_ID:
      return 'Face ID'
    case BiometryType.TOUCH_ID:
      return 'Touch ID'
    case BiometryType.FINGERPRINT:
      return 'fingerprint'
    case BiometryType.FACE_AUTHENTICATION:
      return 'face unlock'
    case BiometryType.DEVICE_CREDENTIAL:
      return 'your passcode'
    default:
      return Capacitor.getPlatform() === 'ios' ? 'Face ID' : 'biometrics'
  }
}

export async function biometricInfo(): Promise<BiometricInfo> {
  if (!Capacitor.isNativePlatform()) return { available: false, label: 'biometrics' }
  try {
    const result = await NativeBiometric.isAvailable({ useFallback: true })
    return { available: result.isAvailable, label: labelFor(result.biometryType) }
  } catch {
    return { available: false, label: 'biometrics' }
  }
}

/** Ask for Face ID / fingerprint (falling back to the device passcode on iOS). */
export async function verifyUser(reason: string): Promise<boolean> {
  try {
    await NativeBiometric.verifyIdentity({
      reason,
      title: 'Unlock Vixi',
      subtitle: reason,
      negativeButtonText: 'Cancel',
      useFallback: true,
      maxAttempts: 3,
    })
    return true
  } catch {
    return false
  }
}

/** How long the app may sit in the background before the lock comes back. */
export const LOCK_GRACE_MS = 60_000
