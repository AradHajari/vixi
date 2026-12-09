// Settings → Machines → Vixi Cloud: the owner's computers paired with their cloud agent, online or last seen.
//
// Pairing is upstream's "Execution on this computer" (user-device-section.tsx): every Vixi desktop app
// with it on declares its computer to the agent it is connected to. The agent lists the computers it has
// seen (GET /api/plugins/vixi-cloud/machines, vixi/plugins/vixi_cloud/machines.py); this reads that list
// over the saved Vixi Cloud connection and shows it with upstream's settings rows and pills.
import { useQuery } from '@tanstack/react-query'

import { hermesApi } from '@/api/client'
import { ListRow, Pill } from '@/app/settings/primitives'
import { Monitor } from '@/lib/icons'

import { VIXI_PAIRED_COPY as copy } from './copy'

export interface PairedComputer {
  app_version?: string
  computer_use?: boolean
  device_id: string
  execution: 'always' | 'ask' | 'off'
  last_seen: null | string
  name: string
  online: boolean
  os?: 'linux' | 'macos' | 'windows'
  os_version?: string
}

const POLL_MS = 30_000

export function getPairedComputers(connectionId: string): Promise<{ machines: PairedComputer[] }> {
  return hermesApi<{ machines: PairedComputer[] }>({ connectionId, path: '/api/plugins/vixi-cloud/machines' })
}

/** "just now", "5 min ago", "3 h ago", "2 days ago" (no live clock: the list re-reads every 30 s). */
export function seenAgo(iso: null | string, now = Date.now()): string {
  const at = iso ? Date.parse(iso) : Number.NaN

  if (Number.isNaN(at)) {
    return copy.neverSeen
  }

  const minutes = Math.max(0, Math.round((now - at) / 60_000))

  if (minutes < 1) {
    return copy.seen('just now')
  }

  if (minutes < 60) {
    return copy.seen(`${minutes} min ago`)
  }

  const hours = Math.round(minutes / 60)

  if (hours < 48) {
    return copy.seen(`${hours} h ago`)
  }

  return copy.seen(`${Math.round(hours / 24)} days ago`)
}

function describe(computer: PairedComputer): string {
  const parts = [computer.os_version, copy.execution[computer.execution], computer.computer_use ? copy.screen : null]

  return parts.filter(Boolean).join(' · ')
}

/** The agent's paired computers; `connectionId` is the saved Vixi Cloud connection. */
export function PairedComputers({ connectionId }: { connectionId: string }) {
  const query = useQuery({
    queryFn: () => getPairedComputers(connectionId),
    queryKey: ['vixi', 'paired-computers', connectionId],
    refetchInterval: POLL_MS,
    retry: false
  })

  if (query.isError) {
    return null // an agent image without the list, or signed out of the agent: the card says so already
  }

  const computers = query.data?.machines ?? []

  return (
    <div className="grid gap-1 border-t border-(--ui-border) pt-3" data-vixi-paired-computers={computers.length}>
      <div className="text-sm font-medium">{copy.title}</div>
      {query.data && computers.length === 0 && <div className="text-xs text-muted-foreground">{copy.empty}</div>}
      {computers.map(computer => (
        <div data-vixi-paired-computer={computer.online ? 'online' : 'offline'} key={computer.device_id}>
          <ListRow
            action={
              <Pill tone={computer.online ? 'success' : 'muted'}>{computer.online ? copy.online : copy.offline}</Pill>
            }
            description={describe(computer)}
            hint={computer.online ? undefined : seenAgo(computer.last_seen)}
            title={
              <span className="inline-flex items-center gap-1.5">
                <Monitor className="size-3.5" />
                {computer.name}
              </span>
            }
          />
        </div>
      ))}
    </div>
  )
}
