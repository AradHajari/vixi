// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

const effects = vi.hoisted(() => ({ openExternalLink: vi.fn() }))

vi.mock('@/lib/external-link', () => ({ openExternalLink: effects.openExternalLink }))

import { UpstreamCredit } from './upstream-credit'

afterEach(cleanup)

it('credits Hermes Agent by Nous Research and opens its repository', () => {
  render(<UpstreamCredit />)
  const link = screen.getByText('Vixi is based on Hermes Agent by Nous Research (MIT).')

  expect(link.closest('a')?.getAttribute('href')).toBe('https://github.com/NousResearch/hermes-agent')
  fireEvent.click(link)
  expect(effects.openExternalLink).toHaveBeenCalledWith('https://github.com/NousResearch/hermes-agent')
})
