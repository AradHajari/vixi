// "Share…" beside Download in the Library's previews: the item's file (or inline image) as a public
// link. The bytes are read from the gateway that owns the item's chat, and that same gateway uploads
// them, so a remote or cloud chat's file never passes through another machine's account.
import { useState } from 'react'

import type { ArtifactRecord } from '@/app/artifacts/artifact-utils'
import type { IndexedChat } from '@/app/artifacts/item-index-snapshot'
import { itemOwner } from '@/app/library/library-actions'
import { Button } from '@/components/ui/button'
import { PixelIcon } from '@/components/ui/pixel-icon'
import { Tip } from '@/components/ui/tooltip'
import { isArtifactFilePath, mediaName } from '@/lib/media'

import { VIXI_SHARE_COPY as copy } from './copy'
import { ShareDialog } from './share-dialog'
import { readShareableFile } from './share-file'

/** Only items with bytes to share: a file path, or an inline (data:) image. Web links are not files. */
export function isShareableItem(item: ArtifactRecord): boolean {
  return isArtifactFilePath(item.value) || item.value.startsWith('data:')
}

export function ShareItemButton({ chat, item }: { chat: IndexedChat | undefined; item: ArtifactRecord }) {
  const [open, setOpen] = useState(false)

  if (!isShareableItem(item)) {
    return null
  }

  const owner = itemOwner(chat) ?? { profile: chat?.profile ?? item.profile }
  const name = item.value.startsWith('data:') ? item.label || 'image' : mediaName(item.value)

  return (
    <>
      <Tip label={copy.menuItem}>
        <Button aria-label={copy.menuItem} onClick={() => setOpen(true)} size="icon" variant="ghost">
          <PixelIcon name="link" />
        </Button>
      </Tip>
      {/* The dialog is portalled, but React still bubbles its keys to the preview, whose Escape goes
          back and whose arrows step to the next item: keep them inside the dialog. */}
      <div className="contents" onKeyDown={event => event.stopPropagation()}>
        <ShareDialog
          onOpenChange={setOpen}
          open={open}
          target={{
            kind: 'file',
            name,
            read: () => readShareableFile(item.value, owner, item.sessionId),
            scope: owner,
            sessionId: item.sessionId
          }}
        />
      </div>
    </>
  )
}
