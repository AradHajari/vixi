/**
 * Vixi: carries out a `vixi://open?url=<agent url>` deep link (see lib/vixi-open-link.ts for what
 * is allowed). An allowed link switches to its saved connection through the same `selectConnection`
 * a source pick uses, then shows the page; a refused one only shows an error toast.
 */

import { resolveVixiOpenLink, type VixiOpenRefusal } from '@/lib/vixi-open-link'
import { $connectionsRegistry } from '@/store/connection-registry-state'
import { refreshConnectionsRegistry, selectConnection } from '@/store/connections'
import { notify } from '@/store/notifications'

const REFUSAL_MESSAGES: Record<VixiOpenRefusal, string> = {
  malformed: 'This link is not a valid Vixi agent link.',
  'not-allowed': 'Vixi only opens links to agents you have connected in this app.',
  'not-connected': 'This Vixi agent is not connected in this app. Add it in Settings, then open the link again.'
}

export async function openVixiAgentLink(
  url: string | undefined,
  navigate: (path: string) => void,
  options: { dev?: boolean } = { dev: import.meta.env.DEV }
): Promise<void> {
  const registry = $connectionsRegistry.get() ?? (await refreshConnectionsRegistry().catch(() => null))
  const result = resolveVixiOpenLink(url, registry?.connections ?? [], options)

  if (result.type === 'refused') {
    notify({ kind: 'error', title: "Couldn't open link", message: REFUSAL_MESSAGES[result.reason] })

    return
  }

  try {
    await selectConnection(result.connectionId)
  } catch {
    notify({ kind: 'error', title: "Couldn't open link", message: 'Vixi could not switch to that agent.' })

    return
  }

  if (result.path !== '/') {
    navigate(result.path)
  }
}
