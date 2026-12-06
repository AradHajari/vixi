import type { SharePayload, SharedFile } from '../core/deeplink'

/**
 * Put shared content into a new chat in the upstream web app's composer. The composer has no
 * public API, so this uses what a user could do: open a new chat (the app's hash route `#/`),
 * paste text, drop files and, for "Ask Vixi", press Enter. It targets the composer's stable
 * `data-slot` and falls back to the first large text box.
 */

/** The web app's new-chat route (HashRouter; NEW_CHAT_ROUTE in apps/desktop/src/app/routes.ts). */
export const NEW_CHAT_HASH = '#/'

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))

/** Go to a new chat unless already there, and let the app render it. */
export async function openNewChat(loc: Location = location): Promise<void> {
  if (loc.hash === NEW_CHAT_HASH || loc.hash === '' || loc.hash === '#') return
  loc.hash = NEW_CHAT_HASH
  await nextFrame()
  await nextFrame()
}

const COMPOSER_SELECTORS = [
  "[data-slot='composer-rich-input']",
  "[data-slot='composer-input']",
  'textarea',
  "[contenteditable='true']",
]

export function findComposer(doc: Document = document): HTMLElement | null {
  for (const selector of COMPOSER_SELECTORS) {
    const el = doc.querySelector<HTMLElement>(selector)
    if (el) return el
  }
  return null
}

export function waitForComposer(timeoutMs = 20_000, doc: Document = document): Promise<HTMLElement | null> {
  const found = findComposer(doc)
  if (found) return Promise.resolve(found)
  return new Promise((resolve) => {
    const observer = new MutationObserver(() => {
      const el = findComposer(doc)
      if (el) {
        observer.disconnect()
        clearTimeout(timer)
        resolve(el)
      }
    })
    const timer = setTimeout(() => {
      observer.disconnect()
      resolve(null)
    }, timeoutMs)
    observer.observe(doc.documentElement, { childList: true, subtree: true })
  })
}

/** The text to place in the composer for a share. */
export function shareText(share: SharePayload): string {
  const parts: string[] = []
  if (share.title && share.title !== share.text) parts.push(share.title)
  if (share.text) parts.push(share.text)
  if (share.url && !share.text?.includes(share.url)) parts.push(share.url)
  return parts.join('\n')
}

function toFile(f: SharedFile): File {
  const binary = atob(f.data)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return new File([bytes], f.name, { type: f.mimeType })
}

function insertText(el: HTMLElement, text: string): void {
  el.focus()
  const data = new DataTransfer()
  data.setData('text/plain', text)
  const pasted = el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  // If no editor handled the paste, insert the text directly.
  if (pasted) {
    if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) {
      el.setRangeText(text, el.selectionStart ?? el.value.length, el.selectionEnd ?? el.value.length, 'end')
      el.dispatchEvent(new Event('input', { bubbles: true }))
    } else {
      // Deprecated but still the only way to edit a contenteditable like a user would.
      // eslint-disable-next-line @typescript-eslint/no-deprecated
      document.execCommand('insertText', false, text)
    }
  }
}

function dropFiles(el: HTMLElement, files: File[]): void {
  const data = new DataTransfer()
  for (const f of files) data.items.add(f)
  for (const type of ['dragenter', 'dragover', 'drop']) {
    el.dispatchEvent(new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true }))
  }
}

function pressEnter(el: HTMLElement): void {
  for (const type of ['keydown', 'keyup']) {
    el.dispatchEvent(new KeyboardEvent(type, { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }))
  }
}

export async function putInComposer(share: SharePayload): Promise<boolean> {
  await openNewChat()
  const el = await waitForComposer()
  if (!el) return false
  const text = shareText(share)
  if (text) insertText(el, text)
  if (share.files?.length) dropFiles(el, share.files.map(toFile))
  el.focus()
  if (share.send && text && !share.files?.length) {
    // Let the editor take the pasted text before sending it.
    await nextFrame()
    await nextFrame()
    pressEnter(el)
  }
  return true
}
