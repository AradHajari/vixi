type Child = Node | string | null | undefined | false
type Attrs = Record<string, string | boolean | ((event: Event) => void) | undefined>

/** Minimal element builder: text is always set as text, never parsed as HTML. */
export function h(tag: string, attrs: Attrs = {}, ...children: Child[]): HTMLElement {
  const el = document.createElement(tag)
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === false) continue
    if (typeof value === 'function') el.addEventListener(key.replace(/^on/, '').toLowerCase(), value)
    else if (value === true) el.setAttribute(key, '')
    else el.setAttribute(key, value)
  }
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue
    el.append(typeof child === 'string' ? document.createTextNode(child) : child)
  }
  return el
}

export function img(src: string, alt: string, className: string): HTMLImageElement {
  const el = document.createElement('img')
  el.src = src
  el.alt = alt
  el.className = className
  el.draggable = false
  return el
}
