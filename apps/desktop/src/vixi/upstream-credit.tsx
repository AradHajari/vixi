import { openExternalLink } from '@/lib/external-link'

// The one place the desktop app names the project Vixi is based on: Settings → About. Both strings are kept
// verbatim by the brand transform (vixi/brand/copy-rules.json kept_literals), so the product rename never turns the
// credit into "Vixi is based on Vixi". Kept out of everyday UI (onboarding, menus, logs).
export const UPSTREAM_CREDIT = 'Vixi is based on Hermes Agent by Nous Research (MIT).'
export const UPSTREAM_REPO_URL = 'https://github.com/NousResearch/hermes-agent'

export function UpstreamCredit() {
  return (
    <p className="mt-6 text-center text-xs text-muted-foreground" data-upstream-credit="">
      <a
        className="underline underline-offset-2 hover:text-foreground"
        href={UPSTREAM_REPO_URL}
        onClick={event => {
          event.preventDefault()
          openExternalLink(UPSTREAM_REPO_URL)
        }}
      >
        {UPSTREAM_CREDIT}
      </a>
    </p>
  )
}
