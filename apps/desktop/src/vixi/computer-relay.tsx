// Sharing this computer with the owner's Vixi Cloud agent (vixi/relay, vixi/docs/computer-relay.md).
//
// * `ComputerShareCard` (Settings → Gateways → Vixi Cloud): the per-session consent. The owner shares
//   their signed-in Chrome; nothing is shared until they start, and every start is a new session. The
//   computer itself (commands, files, screen) is upstream's "Execution on this computer", whose mode the
//   card names (a relay started from `python -m vixi.relay --computer` still shares the screen).
// * `ComputerRelayIndicator` (app shell): while sharing, a bar above the statusbar says the agent can use
//   this computer, shows what it last did, and has the Stop button (the kill switch). Its status poll is
//   also the relay's heartbeat: when no window has read it for two minutes (the app was closed or hung),
//   the backend stops sharing on its own.
import { agentUserDeviceMode } from '@hermes/shared'
import { useStore } from '@nanostores/react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { useI18n } from '@/i18n'
import { Globe, Loader2, Monitor, Square } from '@/lib/icons'
import { type ButterbarItem, useButterbar } from '@/store/butterbar'
import { notify, notifyError } from '@/store/notifications'
import { $userDevice, loadUserDevice } from '@/store/user-device'

import {
  getRelay,
  RELAY_ACTIVE,
  type RelayActivity,
  type RelayChoice,
  type RelayStatus,
  startRelay,
  stopRelay,
  VixiUnavailableError
} from './api'
import { VIXI_RELAY_COPY as copy } from './copy'

export const RELAY_QUERY_KEY = ['vixi', 'relay'] as const
const POLL_MS = 2000

export function isSharing(status: null | RelayStatus | undefined): boolean {
  return Boolean(status && RELAY_ACTIVE.has(status.state))
}

/** What is shared, in words ("your Chrome and this computer"). */
export function sharedWhat(status: Pick<RelayStatus, 'browser' | 'computer'>): string {
  return status.browser && status.computer ? copy.both : status.browser ? copy.chrome : copy.computer
}

/** The line the indicator shows. */
export function relayLine(status: RelayStatus): string {
  const what = sharedWhat(status)
  const dry = status.computer && status.computer_mode === 'dry_run' ? ` ${copy.dryRunTag}` : ''

  if (status.state === 'connected') {
    const last: RelayActivity | undefined = status.activity?.[status.activity.length - 1]
    const lastText = last ? ` · ${last.text}${last.count && last.count > 1 ? ` (×${last.count})` : ''}` : ''

    return `${copy.using(what)}${dry}${lastText}`
  }

  if (status.state === 'waiting') {
    return `${copy.waiting(what)}${dry}`
  }

  if (status.state === 'reconnecting') {
    return `${copy.reconnecting(what)}${dry}`
  }

  return `${copy.connecting(what)}${dry}`
}

/** Say when the agent gets access, and why sharing ended when the owner did not end it. */
export function announceTransition(before: null | RelayStatus | undefined, after: null | RelayStatus) {
  if (!after || before?.state === after.state) {
    return
  }

  if (after.state === 'connected') {
    notify({ kind: 'info', title: copy.title, message: copy.started(sharedWhat(after)) })
  } else if (after.state === 'error' && isSharing(before)) {
    notify({ kind: 'error', title: copy.ended, message: after.error || copy.endedBody })
  }
}

function useRelayStatus() {
  const queryClient = useQueryClient()

  return useQuery({
    queryFn: async (): Promise<null | RelayStatus> => {
      try {
        const result = await getRelay()
        const status = result.ok ? result.relay : null

        announceTransition(queryClient.getQueryData<null | RelayStatus>(RELAY_QUERY_KEY), status)

        return status
      } catch (error) {
        if (error instanceof VixiUnavailableError) {
          return null // a runtime without the relay
        }

        throw error
      }
    },
    queryKey: RELAY_QUERY_KEY,
    // Fast only while sharing (the indicator and the heartbeat); otherwise read once.
    refetchInterval: query => (isSharing(query.state.data) ? POLL_MS : false),
    refetchIntervalInBackground: true,
    retry: false
  })
}

async function stopSharing(setData: (status: RelayStatus) => void) {
  try {
    const result = await stopRelay()

    if (result.ok) {
      setData(result.relay)
    }
  } catch (error) {
    notifyError(error, copy.stopFailed)
  }
}

function IndicatorLine({ onStop, status }: { onStop: () => void; status: RelayStatus }) {
  return (
    <span className="inline-flex items-center gap-2" data-vixi-relay={status.state}>
      <span className="truncate">{relayLine(status)}</span>
      <Button
        className="h-4 px-1.5 text-[0.6875rem]"
        data-vixi-relay-stop
        onClick={onStop}
        size="xs"
        type="button"
        variant="outline"
      >
        <Square className="size-2.5" />
        {copy.stop}
      </Button>
    </span>
  )
}

/** App-shell indicator and kill switch; renders into the butterbar while sharing. */
export function ComputerRelayIndicator() {
  const queryClient = useQueryClient()
  const { data } = useRelayStatus()
  const status = data ?? null
  const sharing = isSharing(status)
  const setData = (next: RelayStatus) => queryClient.setQueryData(RELAY_QUERY_KEY, next)

  const item = useMemo<ButterbarItem | null>(
    () =>
      sharing && status
        ? {
            durationMs: 60_000,
            icon: status.computer ? <Monitor className="size-3" /> : <Globe className="size-3" />,
            id: 'vixi-computer-relay',
            node: <IndicatorLine onStop={() => void stopSharing(setData)} status={status} />,
            priority: 100,
            tone: 'warn'
          }
        : null,
    // eslint-disable-next-line react-hooks/exhaustive-deps -- setData is stable through queryClient
    [sharing, status]
  )

  useButterbar(item)

  return null
}

/** The consent card in the Vixi Cloud panel. */
export function ComputerShareCard({ agentReady }: { agentReady: boolean }) {
  const queryClient = useQueryClient()
  const { data } = useRelayStatus()
  const status = data ?? null
  const sharing = isSharing(status)
  // The computer itself (commands, files, screen) is upstream's "Execution on this computer"; the relay
  // shares only the signed-in Chrome (vixi/docs/computer-relay.md § Paired computers).
  const [choice, setChoice] = useState<RelayChoice>({ browser: true, computer: false })
  const [busy, setBusy] = useState(false)
  const setData = (next: RelayStatus) => queryClient.setQueryData(RELAY_QUERY_KEY, next)
  const { t } = useI18n()
  const device = useStore($userDevice)
  const deviceMode = device ? (agentUserDeviceMode(device, { connectionId: null, profile: null }) === 'on' ? t.common.on : t.common.off).toLowerCase() : null

  useEffect(() => {
    void loadUserDevice()
  }, [])

  if (data === undefined) {
    return <Loader2 className="size-4 animate-spin text-muted-foreground" />
  }

  if (data === null) {
    return null // a runtime without the relay
  }

  const start = async () => {
    setBusy(true)

    try {
      const result = await startRelay(choice)

      if (!result.ok) {
        notify({ kind: 'error', title: copy.startFailed, message: result.error.message })

        return
      }

      setData(result.relay)
    } catch (error) {
      notifyError(error, copy.startFailed)
    } finally {
      setBusy(false)
    }
  }

  const lastError = status?.state === 'error' && status.error ? status.error : null

  return (
    <div className="grid gap-2 border-t border-(--ui-border) pt-3" data-vixi-relay-card={status?.state ?? 'off'}>
      <div className="grid gap-0.5">
        <div className="text-sm font-medium">{copy.cardTitle}</div>
        <div className="text-xs text-muted-foreground">{sharing ? relayLine(status!) : copy.cardBody}</div>
        {lastError && !sharing && <div className="text-xs text-destructive">{lastError}</div>}
      </div>
      {sharing ? (
        <div>
          <Button onClick={() => void stopSharing(setData)} size="sm" type="button" variant="destructive">
            <Square className="size-3.5" />
            {copy.stop}
          </Button>
        </div>
      ) : (
        <>
          <label className="flex items-center justify-between gap-3 text-xs">
            <span>
              <span className="font-medium">{copy.chromeLabel}</span>
              <span className="block text-muted-foreground">{copy.chromeHint}</span>
            </span>
            <Switch
              aria-label={copy.chromeLabel}
              checked={choice.browser}
              onCheckedChange={browser => setChoice(c => ({ ...c, browser }))}
            />
          </label>
          {deviceMode && (
            <div className="text-xs" data-vixi-relay-execution={deviceMode}>
              <span className="font-medium">{copy.computerLabel}</span>
              <span className="block text-muted-foreground">{copy.executionHint(deviceMode)}</span>
            </div>
          )}
          <div className="flex items-center gap-2">
            <Button
              disabled={busy || !agentReady || !choice.browser}
              onClick={() => void start()}
              size="sm"
              type="button"
            >
              {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Monitor className="size-3.5" />}
              {busy ? copy.starting : copy.start}
            </Button>
            <span className="text-xs text-muted-foreground">{copy.consent}</span>
          </div>
        </>
      )}
    </div>
  )
}
