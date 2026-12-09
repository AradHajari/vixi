// Settings → Gateways, cloud mode: the Vixi Cloud card in place of upstream's Nous Cloud picker.
// "Connect my Vixi agent" asks the backend for the account's agent (GET app.tavix.dev/api/me/agent),
// saves it as an ordinary remote connection (kind remote, oauth) in the connection registry, signs in
// with the registry's remote OIDC flow and switches to it. A sleeping agent is woken first; one that is
// still being set up is polled; an account with no agent is sent to app.tavix.dev to start one.
// Below it, the computers paired with that agent, online or last seen (paired-computers.tsx; pairing is
// upstream's "Execution on this computer"), and "Your computer", which shares this computer's signed-in
// Chrome with the agent (computer-relay.tsx).
import { useStore } from '@nanostores/react'
import { useQuery } from '@tanstack/react-query'
import { VIXI_HOSTS, VIXI_LINKS } from '@vixi/services'
import { useState } from 'react'

import { ListRow } from '@/app/settings/primitives'
import { useSettingsRequestScope } from '@/app/settings/profile-scope'
import { SettingsCard } from '@/app/settings/settings-card'
import { Button } from '@/components/ui/button'
import type { DesktopConnectionsRegistry } from '@/global'
import { profileScopeKey } from '@/hermes'
import { openExternalLink } from '@/lib/external-link'
import { Cloud, ExternalLink, Loader2, LogIn, Power } from '@/lib/icons'
import { $connectionsRegistry, refreshConnectionsRegistry, selectConnection } from '@/store/connections'
import { notify, notifyError } from '@/store/notifications'
import { $settingsRequestProfile } from '@/store/settings-scope'

import { getVixiAgent, type VixiAgent, VixiServiceError, wakeVixiAgent } from './api'
import { ComputerShareCard } from './computer-relay'
import { VIXI_CLOUD_COPY as copy } from './copy'
import { PairedComputers } from './paired-computers'
import { useVixiAccount } from './use-vixi-account'

const LABEL = 'Vixi Cloud'
const POLL_FLOOR_S = 3
const POLL_CEIL_S = 30

const sameUrl = (a?: string, b?: string) =>
  Boolean(a && b) && a!.replace(/\/+$/, '').toLowerCase() === b!.replace(/\/+$/, '').toLowerCase()

/** The registry row already pointing at this agent, and a label no other row uses. */
export function planConnection(registry: DesktopConnectionsRegistry | null, url: string) {
  const rows = registry?.connections ?? []
  const existing = rows.find(row => (row.kind === 'remote' || row.kind === 'cloud') && sameUrl(row.url, url))
  const taken = new Set(rows.filter(row => row !== existing).map(row => row.label))
  let label = existing?.label ?? LABEL

  for (let n = 2; taken.has(label); n += 1) {
    label = `${LABEL} ${n}`
  }

  return { existing, label }
}

type Phase = 'connecting' | 'idle' | 'waking'

interface CloudActionProps {
  agent: null | VixiAgent
  error: null | string
  onConnect: (url: string) => void
  onRetry: () => void
  onSignIn: () => void
  onWake: () => void
  phase: Phase
  signedIn: boolean
}

/** The card's one action for where the account and its agent are: sign in, connect, wake, start or retry. */
function CloudAction({ agent, error, onConnect, onRetry, onSignIn, onWake, phase, signedIn }: CloudActionProps) {
  const busy = phase !== 'idle'

  if (!signedIn) {
    return (
      <Button onClick={onSignIn} size="sm" type="button">
        <LogIn className="size-3.5" />
        {copy.signIn}
      </Button>
    )
  }

  if (agent?.status === 'running' && agent.url) {
    const url = agent.url

    return (
      <Button disabled={busy} onClick={() => onConnect(url)} size="sm" type="button">
        {phase === 'connecting' ? <Loader2 className="size-3.5 animate-spin" /> : <Cloud className="size-3.5" />}
        {phase === 'connecting' ? copy.connecting : copy.connect}
      </Button>
    )
  }

  if (agent?.status === 'sleeping') {
    return (
      <Button disabled={busy} onClick={onWake} size="sm" type="button">
        {phase === 'waking' ? <Loader2 className="size-3.5 animate-spin" /> : <Power className="size-3.5" />}
        {phase === 'waking' ? copy.waking : copy.wake}
      </Button>
    )
  }

  if (agent?.status === 'provisioning') {
    return <Loader2 aria-label={copy.provisioning} className="size-4 animate-spin text-muted-foreground" />
  }

  if (agent?.status === 'none') {
    return (
      <Button onClick={() => openExternalLink(VIXI_LINKS.cloud)} size="sm" type="button" variant="outline">
        {copy.start}
        <ExternalLink className="size-3.5" />
      </Button>
    )
  }

  if (error) {
    return (
      <Button onClick={onRetry} size="sm" type="button" variant="outline">
        {copy.retry}
      </Button>
    )
  }

  return <Loader2 className="size-4 animate-spin text-muted-foreground" />
}

export function VixiCloudPanel() {
  const scope = useSettingsRequestScope(useStore($settingsRequestProfile))
  const account = useVixiAccount(scope)
  const signedIn = account.data?.signed_in === true
  const [phase, setPhase] = useState<Phase>('idle')

  // The agent while signed in; re-read on its own while it is being set up (no sooner than Vixi asks).
  const agentQuery = useQuery({
    enabled: signedIn,
    queryFn: async () => {
      const result = await getVixiAgent(scope)

      if (!result.ok) {
        throw new VixiServiceError(result.error)
      }

      return result.agent
    },
    queryKey: ['vixi', 'agent', profileScopeKey(scope)],
    refetchInterval: query =>
      query.state.data?.status === 'provisioning'
        ? Math.min(POLL_CEIL_S, Math.max(POLL_FLOOR_S, query.state.data.retry_after ?? 5)) * 1000
        : false,
    retry: false
  })

  const agent: null | VixiAgent = agentQuery.data ?? null
  const registry = useStore($connectionsRegistry)
  // The saved connection to the running agent: its paired computers are read through it (never wakes it).
  const agentConnection =
    agent?.status === 'running' && agent.url ? planConnection(registry, agent.url).existing : undefined
  const error = agentQuery.error ? agentQuery.error.message : null
  const load = () => void agentQuery.refetch()

  const wake = async () => {
    setPhase('waking')

    try {
      const result = await wakeVixiAgent(scope)

      if (!result.ok) {
        notify({ kind: 'error', title: copy.failed, message: result.error.message })

        return
      }

      await agentQuery.refetch()
    } catch (err) {
      notifyError(err, copy.failed)
    } finally {
      setPhase('idle')
    }
  }

  const connect = async (url: string) => {
    const desktop = window.hermesDesktop

    if (!desktop?.connections || !desktop.oauthLoginConnectionConfig) {
      openExternalLink(url)

      return
    }

    setPhase('connecting')

    try {
      const { existing, label } = planConnection(await desktop.connections.list(), url)

      const saved = await desktop.connections.save({
        ...(existing ? { id: existing.id } : {}),
        authMode: 'oauth',
        kind: 'remote',
        label,
        url
      })

      const login = await desktop.oauthLoginConnectionConfig(url, {
        authMode: 'oauth',
        connectionId: saved.connection.id,
        kind: 'remote',
        label
      })

      await refreshConnectionsRegistry()

      if (!login.connected) {
        notify({ kind: 'warning', title: copy.failed, message: login.error || copy.connected })

        return
      }

      await selectConnection(saved.connection.id, { preserveRoute: true })
      notify({ kind: 'success', title: copy.title, message: existing ? copy.alreadyConnected : copy.running })
    } catch (err) {
      notifyError(err, copy.failed)
    } finally {
      setPhase('idle')
    }
  }

  const action = (
    <CloudAction
      agent={agent}
      error={error}
      onConnect={url => void connect(url)}
      onRetry={load}
      onSignIn={account.signIn}
      onWake={() => void wake()}
      phase={phase}
      signedIn={signedIn}
    />
  )

  const description = !signedIn ? copy.signedOut : error ? error : agent ? copy[agent.status] : copy.description

  return (
    <SettingsCard classicClassName="mt-5 grid gap-1" className="portal-connection-panel">
      <div data-vixi-cloud={agent?.status ?? (signedIn ? 'loading' : 'signed-out')}>
        <ListRow
          action={action}
          description={description}
          hint={agent?.url ? new URL(agent.url).host : `*.${VIXI_HOSTS.agentsDomain}`}
          title={copy.title}
        />
      </div>
      {agentConnection && <PairedComputers connectionId={agentConnection.id} />}
      {/* Sharing this computer: only once there is an agent to share with (a sleeping one is woken). */}
      {signedIn && (agent?.status === 'running' || agent?.status === 'sleeping') && <ComputerShareCard agentReady />}
    </SettingsCard>
  )
}
