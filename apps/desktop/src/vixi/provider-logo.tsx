// A provider's mark in the onboarding and Providers rows. Vixi wears its own art; providers with a
// published brand mark (simpleicons.org) wear theirs, in the ink colour; the rest, Nous Portal and
// OpenAI included (no mark is published for them), get the same neutral glyph, so no third-party row
// borrows Vixi's logo or a lookalike.
import {
  SiAnthropic,
  SiClaude,
  SiDeepseek,
  SiGithubcopilot,
  SiGooglegemini,
  SiHuggingface,
  SiKimi,
  SiMinimax,
  SiMistralai,
  SiNvidia,
  SiOllama,
  SiOpenrouter,
  SiQwen,
  SiX
} from '@icons-pack/react-simple-icons'
import { VIXI_PROVIDER_ID } from '@vixi/services'

import type { BrandIcon } from '@/lib/brand-icon'
import { Box } from '@/lib/icons'
import { cn } from '@/lib/utils'

import vixiMarkDark from '../../../../vixi/brand/logo/vixi-mark-color-dark.svg'
import vixiMarkLight from '../../../../vixi/brand/logo/vixi-mark-color.svg'

// Keyed by the backend's provider id; a family's several logins share one mark.
const PROVIDER_MARKS: Record<string, BrandIcon> = {
  anthropic: SiAnthropic,
  'claude-code': SiClaude,
  copilot: SiGithubcopilot,
  'copilot-acp': SiGithubcopilot,
  deepseek: SiDeepseek,
  gemini: SiGooglegemini,
  'google-gemini-cli': SiGooglegemini,
  huggingface: SiHuggingface,
  kimi: SiKimi,
  'kimi-coding': SiKimi,
  minimax: SiMinimax,
  'minimax-oauth': SiMinimax,
  mistral: SiMistralai,
  nvidia: SiNvidia,
  ollama: SiOllama,
  openrouter: SiOpenrouter,
  qwen: SiQwen,
  'qwen-oauth': SiQwen,
  xai: SiX,
  'xai-oauth': SiX
}

export function providerMark(providerId: string): BrandIcon | null {
  return PROVIDER_MARKS[providerId.trim().toLowerCase()] ?? null
}

export function ProviderLogo({ className, providerId }: { className?: string; providerId: string }) {
  if (providerId === VIXI_PROVIDER_ID) {
    return (
      <span aria-hidden className={cn('relative inline-flex size-5 shrink-0', className)} data-provider-logo="vixi">
        <img alt="" className="size-full dark:hidden" src={vixiMarkLight} />
        <img alt="" className="hidden size-full dark:block" src={vixiMarkDark} />
      </span>
    )
  }

  const Mark = providerMark(providerId)

  if (Mark) {
    return (
      <span
        aria-hidden
        className={cn(
          'inline-flex size-5 shrink-0 items-center justify-center rounded-md bg-(--ui-bg-tertiary) text-foreground',
          className
        )}
        data-provider-logo={providerId}
      >
        <Mark className="size-3.5" title="" />
      </span>
    )
  }

  return (
    <span
      aria-hidden
      className={cn(
        'inline-flex size-5 shrink-0 items-center justify-center rounded-md bg-(--ui-bg-tertiary) text-muted-foreground',
        className
      )}
      data-provider-logo="generic"
    >
      <Box className="size-3.5" />
    </span>
  )
}
