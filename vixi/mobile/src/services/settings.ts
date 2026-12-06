import { Preferences } from '@capacitor/preferences'

/**
 * Non-secret app settings. Shared by the bootstrap and the agent-page shell script (both run in
 * the same WebView, so they see the same native Preferences store). Tokens are never stored here.
 */
export interface Settings {
  /** Onboarding (notifications, app lock) was shown after sign-in. */
  onboarded: boolean
  /** Require Face ID / fingerprint when opening the app. */
  lockEnabled: boolean
  /** Push registration id from POST /api/push/register, and the token it was made with. */
  pushDeviceId: string | null
  pushToken: string | null
  /** The user declined notifications in onboarding; do not ask again automatically. */
  pushDeclined: boolean
  /** Last agent URL, so the shell can resolve agent paths from notifications. */
  agentUrl: string | null
  email: string | null
}

const DEFAULTS: Settings = {
  onboarded: false,
  lockEnabled: false,
  pushDeviceId: null,
  pushToken: null,
  pushDeclined: false,
  agentUrl: null,
  email: null,
}

const KEY = 'vixi.settings'

export async function loadSettings(): Promise<Settings> {
  const { value } = await Preferences.get({ key: KEY })
  if (!value) return { ...DEFAULTS }
  try {
    return { ...DEFAULTS, ...(JSON.parse(value) as Partial<Settings>) }
  } catch {
    return { ...DEFAULTS }
  }
}

export async function updateSettings(patch: Partial<Settings>): Promise<Settings> {
  const next = { ...(await loadSettings()), ...patch }
  await Preferences.set({ key: KEY, value: JSON.stringify(next) })
  return next
}

/** Forget everything tied to the signed-in account (keeps device preferences like the lock). */
export async function resetAccountSettings(): Promise<void> {
  await updateSettings({ onboarded: false, pushDeviceId: null, pushToken: null, agentUrl: null, email: null })
}
