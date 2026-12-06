// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { NEW_CHAT_HASH, openNewChat, putInComposer, shareText } from '../src/shell/composer'

// jsdom has no clipboard or drag-and-drop events; the WebViews do. Just enough to carry data.
class FakeDataTransfer {
  private readonly text = new Map<string, string>()
  readonly files: File[] = []
  readonly items = { add: (f: File) => void this.files.push(f) }
  setData(type: string, value: string) {
    this.text.set(type, value)
  }
  getData(type: string) {
    return this.text.get(type) ?? ''
  }
}
class FakeClipboardEvent extends Event {
  readonly clipboardData: FakeDataTransfer | null
  constructor(type: string, init: EventInit & { clipboardData?: FakeDataTransfer }) {
    super(type, init)
    this.clipboardData = init.clipboardData ?? null
  }
}
class FakeDragEvent extends Event {
  readonly dataTransfer: FakeDataTransfer | null
  constructor(type: string, init: EventInit & { dataTransfer?: FakeDataTransfer }) {
    super(type, init)
    this.dataTransfer = init.dataTransfer ?? null
  }
}
Object.assign(globalThis, { DataTransfer: FakeDataTransfer, ClipboardEvent: FakeClipboardEvent, DragEvent: FakeDragEvent })

describe('shareText', () => {
  it('joins title, text and url without repeats', () => {
    expect(shareText({ title: 'T', text: 'body', url: 'https://x.test/' })).toBe('T\nbody\nhttps://x.test/')
    expect(shareText({ text: 'see https://x.test/', url: 'https://x.test/' })).toBe('see https://x.test/')
    expect(shareText({})).toBe('')
  })
})

function composer(): HTMLTextAreaElement {
  const el = document.querySelector('textarea')
  if (!el) throw new Error('no composer')
  return el
}

describe('putInComposer', () => {
  beforeEach(() => {
    document.body.innerHTML = '<textarea data-slot="composer-rich-input"></textarea>'
    location.hash = '#/session-42'
  })

  it('opens a new chat first', async () => {
    await openNewChat()
    expect(location.hash).toBe(NEW_CHAT_HASH)
  })

  it('fills the composer and leaves it for review', async () => {
    const el = composer()
    let entered = 0
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') entered++
    })
    expect(await putInComposer({ text: 'hello' })).toBe(true)
    expect(el.value).toBe('hello')
    expect(entered).toBe(0)
    expect(location.hash).toBe(NEW_CHAT_HASH)
  })

  it('presses Enter for "Ask Vixi"', async () => {
    const el = composer()
    const sent: string[] = []
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') sent.push(el.value)
    })
    await putInComposer({ text: 'What is on today?', send: true })
    expect(sent).toEqual(['What is on today?'])
  })

  it('drops files on the composer and never sends them unreviewed', async () => {
    const el = composer()
    const dropped: string[] = []
    let entered = 0
    el.addEventListener('drop', (e) => {
      for (const f of Array.from(e.dataTransfer?.files ?? [])) dropped.push(`${f.name}:${f.type}:${f.size}`)
    })
    el.addEventListener('keydown', () => entered++)
    await putInComposer({ files: [{ name: 'scan.pdf', mimeType: 'application/pdf', data: btoa('%PDF-1.4') }], send: true })
    expect(dropped).toEqual(['scan.pdf:application/pdf:8'])
    expect(entered).toBe(0)
  })
})
