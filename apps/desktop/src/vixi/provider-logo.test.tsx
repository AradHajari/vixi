// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'

import { ProviderLogo } from './provider-logo'

afterEach(cleanup)

it('gives only the Vixi provider the Vixi mark', () => {
  const vixi = render(<ProviderLogo providerId="vixi" />).container

  expect(vixi.querySelector('[data-provider-logo="vixi"]')).toBeTruthy()
  expect(vixi.querySelectorAll('img')).toHaveLength(2)
  cleanup()

  for (const id of ['nous', 'openai-codex', 'some-new-provider']) {
    const other = render(<ProviderLogo providerId={id} />).container

    expect(other.querySelector('[data-provider-logo="generic"]')).toBeTruthy()
    expect(other.querySelector('img')).toBeNull()
    cleanup()
  }
})

it('gives providers with a published mark their own logo, never an image of Vixi', () => {
  for (const id of ['anthropic', 'qwen-oauth', 'xai-oauth', 'openrouter']) {
    const row = render(<ProviderLogo providerId={id} />).container

    expect(row.querySelector(`[data-provider-logo="${id}"] svg`)).toBeTruthy()
    expect(row.querySelector('img')).toBeNull()
    cleanup()
  }
})
