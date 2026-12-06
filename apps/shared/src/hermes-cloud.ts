/**
 * Hermes Cloud agents: their public host is `<label>.agents.nousresearch.com`
 * (staging `<label>.agents.staging-nousresearch.com`), the URL the portal gives
 * each agent. Cloud updates an agent by replacing its image, so nothing may run
 * `hermes update` against one.
 */

// Vixi: Vixi Cloud agents live at `<label>.agents.tavix.dev` (vixi/desktop/services.ts; vixi/UPSTREAM-EDITS.md).
const HERMES_CLOUD_HOST_SUFFIXES = ['.agents.nousresearch.com', '.agents.staging-nousresearch.com', '.agents.tavix.dev']

/** Why an update target is skipped: the platform updates it. */
export const HERMES_CLOUD_MANAGED = 'cloud-managed'

export function isHermesCloudUrl(url: null | string | undefined): boolean {
  if (!url) {
    return false
  }

  try {
    const host = new URL(url).hostname.toLowerCase()

    return HERMES_CLOUD_HOST_SUFFIXES.some(suffix => host.endsWith(suffix))
  } catch {
    return false
  }
}
