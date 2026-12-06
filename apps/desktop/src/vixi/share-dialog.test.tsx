// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type * as ClipboardModule from '@/lib/clipboard'
import type * as NotificationsModule from '@/store/notifications'

import type * as ApiModule from './api'
import type { VixiResult, VixiShare } from './api'
import { ShareDialog, type ShareTarget } from './share-dialog'

const api = vi.hoisted(() => ({
  listVixiShares: vi.fn<() => Promise<VixiResult<{ manage_url: string; shares: VixiShare[] }>>>(),
  revokeVixiShare: vi.fn<() => Promise<VixiResult<{ revoked: string }>>>(),
  shareVixiChat: vi.fn<() => Promise<VixiResult<{ share: VixiShare }>>>(),
  shareVixiFile: vi.fn<() => Promise<VixiResult<{ share: VixiShare }>>>()
}))

const effects = vi.hoisted(() => ({ notify: vi.fn(), writeClipboardText: vi.fn(async () => undefined) }))

vi.mock('./api', async importOriginal => ({ ...(await importOriginal<typeof ApiModule>()), ...api }))
vi.mock('@/lib/clipboard', async importOriginal => ({
  ...(await importOriginal<typeof ClipboardModule>()),
  writeClipboardText: effects.writeClipboardText
}))
vi.mock('@/store/notifications', async importOriginal => ({
  ...(await importOriginal<typeof NotificationsModule>()),
  notify: effects.notify
}))

function link(over: Partial<VixiShare> = {}): VixiShare {
  return {
    createdAt: '2026-12-01T00:00:00.000Z',
    expiresAt: null,
    id: '11111111-1111-4111-8111-111111111111',
    kind: 'chat',
    lastOpenedAt: null,
    mime: 'application/json',
    opens: 2,
    revokedAt: null,
    sessionId: 's1',
    size: 10,
    source: 'desktop',
    state: 'active',
    title: 'Trip',
    url: 'https://app.tavix.dev/s/' + 'a'.repeat(43),
    ...over
  }
}

const CHAT: ShareTarget = {
  kind: 'chat',
  scope: { connectionId: 'local', profile: 'work' },
  sessionId: 's1',
  title: 'Trip'
}

beforeEach(() => {
  api.listVixiShares.mockResolvedValue({ manage_url: 'https://app.tavix.dev/links', ok: true, shares: [] })
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('ShareDialog', () => {
  it('creates a chat link with the chosen expiry and copies it', async () => {
    const created = link({ expiresAt: '2026-12-08T00:00:00.000Z', id: '22222222-2222-4222-8222-222222222222' })
    api.shareVixiChat.mockResolvedValue({ ok: true, share: created })
    render(<ShareDialog onOpenChange={() => undefined} open target={CHAT} />)

    await screen.findByText('Link expires')
    expect(api.listVixiShares).toHaveBeenCalledWith(CHAT.scope, 's1')
    fireEvent.click(screen.getByRole('button', { name: '7 days' }))
    fireEvent.click(screen.getByRole('button', { name: 'Create link' }))

    await waitFor(() => expect(effects.writeClipboardText).toHaveBeenCalledWith(created.url))
    expect(api.shareVixiChat).toHaveBeenCalledWith(CHAT.scope, { expiresInDays: 7, sessionId: 's1', title: 'Trip' })
    expect(await screen.findByDisplayValue(created.url)).toBeTruthy()
    expect(effects.notify).toHaveBeenCalledWith(expect.objectContaining({ message: 'Link copied' }))
  })

  it("lists only this chat's live links and stops one after confirming", async () => {
    const live = link()
    api.listVixiShares.mockResolvedValue({
      manage_url: 'https://app.tavix.dev/links',
      ok: true,
      shares: [
        live,
        link({ id: 'x', state: 'revoked', url: 'https://app.tavix.dev/s/old' }),
        link({ id: 'f', kind: 'file' })
      ]
    })
    api.revokeVixiShare.mockResolvedValue({ ok: true, revoked: live.id })
    render(<ShareDialog onOpenChange={() => undefined} open target={CHAT} />)

    expect(await screen.findByDisplayValue(live.url)).toBeTruthy()
    expect(screen.getAllByTestId('vixi-share-link')).toHaveLength(1)
    expect(screen.getByText('No expiry · Opened 2 times')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Stop sharing' }))
    expect(screen.getByText('Stop sharing this link?')).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button', { name: 'Stop sharing' })[0]!)

    await waitFor(() => expect(screen.queryByDisplayValue(live.url)).toBeNull())
    expect(api.revokeVixiShare).toHaveBeenCalledWith(CHAT.scope, live.id)
  })

  it('explains a signed-out agent instead of failing silently', async () => {
    api.shareVixiChat.mockResolvedValue({ error: { code: 'signed_out', message: 'Sign in.' }, ok: false })
    render(<ShareDialog onOpenChange={() => undefined} open target={CHAT} />)

    fireEvent.click(await screen.findByRole('button', { name: 'Create link' }))

    expect((await screen.findByRole('alert')).textContent).toBe(
      'Sign in to your Vixi account to share. Settings → Vixi Account.'
    )
    expect(effects.writeClipboardText).not.toHaveBeenCalled()
  })

  it('reads a file from its owner only when the link is made', async () => {
    const read = vi.fn(async () => 'data:text/plain;base64,aGk=')
    api.shareVixiFile.mockResolvedValue({ ok: true, share: link({ kind: 'file', title: 'notes.txt' }) })
    const target: ShareTarget = { kind: 'file', name: 'notes.txt', read, scope: { profile: 'work' }, sessionId: 's1' }
    render(<ShareDialog onOpenChange={() => undefined} open target={target} />)

    await screen.findByText('Link expires')
    expect(read).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Create link' }))

    await waitFor(() =>
      expect(api.shareVixiFile).toHaveBeenCalledWith(
        { profile: 'work' },
        { dataUrl: 'data:text/plain;base64,aGk=', expiresInDays: null, name: 'notes.txt', sessionId: 's1' }
      )
    )
  })
})
