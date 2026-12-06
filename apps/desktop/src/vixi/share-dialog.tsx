// "Share…" on a chat (session menus) or a file (Library previews): a public, read-only link on
// app.tavix.dev (vixi/CONTRACT.md "Share links"). The backend that owns the chat or file builds the
// upload (a redacted snapshot, or the file's bytes) and calls Vixi with its own credential; this
// dialog only picks an expiry, shows the chat's live links, copies and revokes them.
import { useCallback, useEffect, useRef, useState } from 'react'

import type { ProfileScope } from '@/api/client'
import { Button } from '@/components/ui/button'
import { CopyButton } from '@/components/ui/copy-button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { writeClipboardText } from '@/lib/clipboard'
import { openExternalLink } from '@/lib/external-link'
import { triggerHaptic } from '@/lib/haptics'
import { notify } from '@/store/notifications'

import {
  listVixiShares,
  revokeVixiShare,
  shareVixiChat,
  shareVixiFile,
  type VixiError,
  type VixiResult,
  type VixiShare,
  type VixiShareExpiry,
  VixiUnavailableError
} from './api'
import { VIXI_SHARE_COPY as copy } from './copy'

export type ShareTarget =
  | { kind: 'chat'; scope: ProfileScope; sessionId: string; title?: string }
  | {
      kind: 'file'
      name: string
      /** The file's bytes as a data: URL, read through the owning gateway's guarded file routes. */
      read: () => Promise<string>
      scope: ProfileScope
      sessionId?: string
    }

type ExpiryId = '1' | '7' | '30' | 'never'

const EXPIRY_OPTIONS: { id: ExpiryId; label: string }[] = [
  { id: 'never', label: copy.expiry.never },
  { id: '1', label: copy.expiry[1] },
  { id: '7', label: copy.expiry[7] },
  { id: '30', label: copy.expiry[30] }
]

const expiryDays = (id: ExpiryId): VixiShareExpiry => (id === 'never' ? null : (Number(id) as 1 | 7 | 30))

const fmtDate = (iso: string) => new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(new Date(iso))

/** User-facing text for a refusal or failure: the code's copy, else the service's own message. */
export function shareErrorText(error: unknown): string {
  if (error instanceof VixiUnavailableError) {
    return copy.errors.unavailable
  }

  const vixi = error as Partial<VixiError> | null

  if (vixi && typeof vixi.code === 'string') {
    return copy.errors[vixi.code] ?? (vixi.message || copy.errors.generic)
  }

  return copy.errors.generic
}

function unwrap<T>(result: VixiResult<T>): T {
  if (!result.ok) {
    throw result.error
  }

  return result
}

/** The links this dialog is about: the chat's, or the file's (same chat, same name). */
function relevant(target: ShareTarget, shares: VixiShare[]): VixiShare[] {
  return shares.filter(
    share =>
      share.state === 'active' &&
      (target.kind === 'chat' ? share.kind === 'chat' : share.kind === 'file' && share.title === target.name)
  )
}

interface LinkRowProps {
  share: VixiShare
  onStop: (share: VixiShare) => Promise<void>
}

function LinkRow({ share, onStop }: LinkRowProps) {
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)

  return (
    <li className="grid gap-1.5" data-testid="vixi-share-link">
      <div className="flex items-center gap-1.5">
        <Input
          aria-label={copy.copyLink}
          className="min-w-0 flex-1 font-mono text-xs"
          onFocus={event => event.currentTarget.select()}
          readOnly
          value={share.url}
        />
        <CopyButton appearance="icon" buttonSize="icon" label={copy.copyLink} text={share.url} title={copy.copyLink} />
      </div>
      <div className="flex min-h-7 items-center gap-2 text-xs text-muted-foreground">
        <span className="tabular-nums">{copy.meta(share.expiresAt, share.opens, fmtDate)}</span>
        <span className="flex-1" />
        {confirm ? (
          <>
            <span className="text-foreground">{copy.stopConfirm}</span>
            <Button
              disabled={busy}
              onClick={() => {
                setBusy(true)
                void onStop(share).finally(() => setBusy(false))
              }}
              size="sm"
              variant="destructive"
            >
              {busy ? copy.stopping : copy.stop}
            </Button>
            <Button disabled={busy} onClick={() => setConfirm(false)} size="sm" variant="ghost">
              {copy.cancel}
            </Button>
          </>
        ) : (
          <Button onClick={() => setConfirm(true)} size="sm" variant="destructiveOutline">
            {copy.stop}
          </Button>
        )}
      </div>
    </li>
  )
}

interface ShareDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  target: ShareTarget
}

export function ShareDialog({ open, onOpenChange, target }: ShareDialogProps) {
  const [links, setLinks] = useState<null | VixiShare[]>(null)
  const [manageUrl, setManageUrl] = useState<null | string>(null)
  const [error, setError] = useState<null | string>(null)
  const [expiry, setExpiry] = useState<ExpiryId>('never')
  const [making, setMaking] = useState(false)
  const [creating, setCreating] = useState(false)
  const { scope } = target
  // Callers build the target (and its scope) on every render: what identifies it is its owner, kind,
  // chat and name. The effect reads the latest object through the ref.
  const targetRef = useRef(target)
  targetRef.current = target
  const targetKey = JSON.stringify([
    scope ?? null,
    target.kind,
    target.sessionId ?? '',
    target.kind === 'file' ? target.name : ''
  ])

  useEffect(() => {
    if (!open) {
      return
    }

    let live = true
    const current = targetRef.current
    setLinks(null)
    setError(null)
    setMaking(false)
    listVixiShares(current.scope, current.sessionId)
      .then(unwrap)
      .then(
        body => {
          if (live) {
            setLinks(relevant(current, body.shares))
            setManageUrl(body.manage_url)
          }
        },
        (err: unknown) => {
          if (live) {
            setLinks([])
            setError(shareErrorText(err))
          }
        }
      )

    return () => {
      live = false
    }
  }, [open, targetKey])

  const create = useCallback(async () => {
    setCreating(true)
    setError(null)

    try {
      const expiresInDays = expiryDays(expiry)

      const result =
        target.kind === 'chat'
          ? await shareVixiChat(target.scope, { expiresInDays, sessionId: target.sessionId, title: target.title })
          : await shareVixiFile(target.scope, {
              dataUrl: await target.read().catch(() => {
                throw { code: 'read_failed', message: copy.errors.read_failed } satisfies VixiError
              }),
              expiresInDays,
              name: target.name,
              sessionId: target.sessionId
            })

      const { share } = unwrap(result)
      setLinks(current => [share, ...(current ?? [])])
      setMaking(false)
      triggerHaptic('success')
      // One step to a link on the clipboard: that is what the person came for.
      const copied = await writeClipboardText(share.url).then(
        () => true,
        () => false
      )
      notify({ durationMs: 2_000, kind: 'success', message: copied ? copy.copied : copy.createdNotCopied })
    } catch (err) {
      setError(shareErrorText(err))
    } finally {
      setCreating(false)
    }
  }, [expiry, target])

  const stop = useCallback(
    async (share: VixiShare) => {
      try {
        unwrap(await revokeVixiShare(scope, share.id))
        setLinks(current => (current ?? []).filter(item => item.id !== share.id))
        notify({ durationMs: 2_000, kind: 'info', message: copy.stopped })
      } catch (err) {
        setError(shareErrorText(err))
      }
    },
    [scope]
  )

  const active = links ?? []
  const showForm = links !== null && (active.length === 0 || making)

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="max-w-lg" data-testid="vixi-share-dialog">
        <DialogHeader>
          <DialogTitle>{target.kind === 'chat' ? copy.chatTitle : copy.fileTitle}</DialogTitle>
          <DialogDescription>{target.kind === 'chat' ? copy.chatBody : copy.fileBody(target.name)}</DialogDescription>
        </DialogHeader>

        {links === null ? (
          <p className="text-sm text-muted-foreground">{copy.loading}</p>
        ) : active.length > 0 ? (
          <section aria-label={copy.activeLinks} className="grid gap-2">
            <ul className="grid gap-3">
              {active.map(share => (
                <LinkRow key={share.id} onStop={stop} share={share} />
              ))}
            </ul>
          </section>
        ) : null}

        {showForm && (
          <div className="flex items-center justify-between gap-3">
            <span className="text-sm text-muted-foreground">{copy.expiresLabel}</span>
            <SegmentedControl onChange={setExpiry} options={EXPIRY_OPTIONS} value={expiry} />
          </div>
        )}

        {error && (
          <p className="text-sm text-destructive" role="alert">
            {error}
          </p>
        )}

        <DialogFooter className="sm:justify-between">
          {manageUrl ? (
            <Button onClick={() => openExternalLink(manageUrl)} type="button" variant="ghost">
              {copy.allLinks}
            </Button>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            {showForm ? (
              <>
                <Button disabled={creating} onClick={() => onOpenChange(false)} type="button" variant="ghost">
                  {copy.cancel}
                </Button>
                <Button disabled={creating} onClick={() => void create()} type="button">
                  {creating ? copy.creating : copy.create}
                </Button>
              </>
            ) : (
              <>
                {links !== null && (
                  <Button onClick={() => setMaking(true)} type="button" variant="ghost">
                    {copy.createAnother}
                  </Button>
                )}
                <Button onClick={() => onOpenChange(false)} type="button">
                  {copy.done}
                </Button>
              </>
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
