// A provider's mark in the onboarding and Providers rows. Only Vixi ships art: every other provider,
// Nous Portal included, gets the same neutral glyph, so no third-party row borrows Vixi's logo (the
// upstream row hardcoded the app icon, which is Vixi art in this build).
import { VIXI_PROVIDER_ID } from '@vixi/services'

import { Box } from '@/lib/icons'
import { cn } from '@/lib/utils'

import vixiMarkDark from '../../../../vixi/brand/logo/vixi-mark-color-dark.svg'
import vixiMarkLight from '../../../../vixi/brand/logo/vixi-mark-color.svg'

export function ProviderLogo({ className, providerId }: { className?: string; providerId: string }) {
  if (providerId === VIXI_PROVIDER_ID) {
    return (
      <span aria-hidden className={cn('relative inline-flex size-5 shrink-0', className)} data-provider-logo="vixi">
        <img alt="" className="size-full dark:hidden" src={vixiMarkLight} />
        <img alt="" className="hidden size-full dark:block" src={vixiMarkDark} />
      </span>
    )
  }

  return (
    <span
      aria-hidden
      className={cn(
        'inline-flex size-5 shrink-0 items-center justify-center rounded bg-(--ui-bg-tertiary) text-muted-foreground',
        className
      )}
      data-provider-logo="generic"
    >
      <Box className="size-3.5" />
    </span>
  )
}
