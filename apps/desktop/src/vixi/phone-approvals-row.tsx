// Settings → Notifications: "Approve from your phone". When a chat on this computer waits for an
// approval or asks a question, the owner's phone gets an actionable notification (vixi/CONTRACT.md
// "Phone approvals"). The switch is `/api/vixi/phone-approvals`: it installs and enables the
// vixi-cloud plugin for the settings scope's profile and reloads plugins in place when it can.
// A signed-in account that never chose gets it on (the backend applies that default on the first read).
//
// Plain state, no query cache: the row sits inside upstream's notifications page, which renders
// without a QueryClientProvider in its own tests. Every failure reads as "not available here".
import { useStore } from '@nanostores/react'
import { useCallback, useEffect, useState } from 'react'

import { ToggleRow } from '@/app/settings/primitives'
import { useSettingsRequestScope } from '@/app/settings/profile-scope'
import { SETTING_IDS, settingElementId } from '@/app/settings/settings-manifest'
import { profileScopeKey } from '@/hermes'
import { useI18n } from '@/i18n'
import { notify } from '@/store/notifications'
import { $settingsRequestProfile } from '@/store/settings-scope'

import { getVixiAccount, getVixiPhoneApprovals, setVixiPhoneApprovals, type VixiPhoneApprovals } from './api'

type RowState =
  | { kind: 'loading' }
  | { kind: 'ready'; signedIn: boolean; value: VixiPhoneApprovals }
  | { kind: 'unavailable' }

export function PhoneApprovalsRow() {
  const { t } = useI18n()
  const copy = t.settings.notifications.phoneApprovals
  const scope = useSettingsRequestScope(useStore($settingsRequestProfile))
  const scopeKey = profileScopeKey(scope)
  const [row, setRow] = useState<RowState>({ kind: 'loading' })
  const [busy, setBusy] = useState(false)

  const load = useCallback(async (): Promise<RowState> => {
    try {
      // The account first: reading the switch for a signed-in account applies the default.
      const account = await getVixiAccount(scope)
      const result = await getVixiPhoneApprovals(scope)

      return result.ok && result.phone_approvals.available
        ? { kind: 'ready', signedIn: account.signed_in, value: result.phone_approvals }
        : { kind: 'unavailable' }
    } catch {
      return { kind: 'unavailable' }
    }
    // scopeKey identifies the scope; the object itself changes identity every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeKey])

  useEffect(() => {
    let live = true
    void load().then(next => live && setRow(next))

    return () => {
      live = false
    }
  }, [load])

  const change = async (enabled: boolean) => {
    if (row.kind !== 'ready') {
      return
    }

    setBusy(true)

    try {
      const result = await setVixiPhoneApprovals(scope, enabled)

      if (!result.ok) {
        throw new Error(result.error.message)
      }

      setRow({ ...row, value: result.phone_approvals })
      notify({
        kind: 'info',
        message: result.phone_approvals.applied === 'next_chat' ? copy.appliedNextChat : copy.appliedNow
      })
    } catch {
      notify({ kind: 'error', message: copy.failed })
    } finally {
      setBusy(false)
    }
  }

  const signedIn = row.kind === 'ready' && row.signedIn

  const description =
    row.kind === 'unavailable' ? copy.unavailable : row.kind === 'ready' && !signedIn ? copy.signedOut : copy.description

  return (
    <ToggleRow
      checked={row.kind === 'ready' && signedIn && row.value.enabled}
      description={description}
      disabled={!signedIn || busy}
      id={settingElementId(SETTING_IDS.notifications.phoneApprovals)}
      label={copy.title}
      onChange={on => void change(on)}
    />
  )
}
