// In-page inventory of one screen: everything a person can see, name or press. Run with
// `page.evaluate(collectInventory)`; the function is self-contained (no closures) so Playwright can
// serialize it. The restyle must never remove an entry (vixi/docs/restyle/inventory-diff.md).
//
// Collected, for visible elements only (a hidden element is not part of what the screen offers):
//   testids   every data-testid
//   controls  each button/link/menuitem/tab/switch/checkbox/radio/option/textbox/combobox, as
//             `role: accessible name` (aria-label, aria-labelledby, title or text)
//   handlers  how many of those controls there are, per role (a control that loses its name still counts)
//   icons     each icon glyph: codicon names, lucide/tabler classes, <img> alt or file, <svg> with a label
//   strings   visible text runs, trimmed and whitespace-collapsed
//   numbers   the strings that carry a digit (counts, sizes, times)
export function collectInventory() {
  const visible = el => {
    if (!(el instanceof Element)) return false
    if (el.closest('[aria-hidden="true"]') && !el.matches('img,svg')) return false
    const style = getComputedStyle(el)
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false
    const rect = el.getBoundingClientRect()
    return rect.width > 0 && rect.height > 0
  }
  const clean = text => (text ?? '').replace(/\s+/g, ' ').trim()
  const textOf = id => clean(document.getElementById(id)?.textContent)
  const nameOf = el =>
    clean(el.getAttribute('aria-label')) ||
    clean((el.getAttribute('aria-labelledby') ?? '').split(/\s+/).map(textOf).join(' ')) ||
    clean(el.getAttribute('title')) ||
    clean(el.textContent) ||
    clean(el.getAttribute('placeholder')) ||
    clean(el.getAttribute('value'))
  const ROLE_OF = { A: 'link', BUTTON: 'button', SELECT: 'combobox', TEXTAREA: 'textbox', SUMMARY: 'button' }
  const roleOf = el => {
    const explicit = el.getAttribute('role')
    if (explicit) return explicit
    if (el.tagName === 'INPUT') {
      const type = (el.getAttribute('type') ?? 'text').toLowerCase()
      return { checkbox: 'checkbox', radio: 'radio', range: 'slider', button: 'button', submit: 'button' }[type] ?? 'textbox'
    }
    if (el.isContentEditable && el.getAttribute('contenteditable') !== null) return 'textbox'
    return ROLE_OF[el.tagName] ?? el.tagName.toLowerCase()
  }

  const testids = new Set()
  for (const el of document.querySelectorAll('[data-testid]')) if (visible(el)) testids.add(el.getAttribute('data-testid'))

  const controls = new Set()
  const handlers = {}
  const CONTROL = [
    'a[href]', 'button', 'summary', 'select', 'textarea', 'input:not([type=hidden])', '[contenteditable=""]', '[contenteditable="true"]',
    '[role=button]', '[role=link]', '[role=menuitem]', '[role=menuitemradio]', '[role=menuitemcheckbox]', '[role=tab]',
    '[role=switch]', '[role=checkbox]', '[role=radio]', '[role=option]', '[role=combobox]', '[role=textbox]', '[role=slider]', '[role=treeitem]'
  ].join(',')
  for (const el of document.querySelectorAll(CONTROL)) {
    if (!visible(el)) continue
    const role = roleOf(el)
    handlers[role] = (handlers[role] ?? 0) + 1
    controls.add(`${role}: ${nameOf(el).slice(0, 80)}`)
  }

  const icons = new Set()
  for (const el of document.querySelectorAll('.codicon, svg, img, [data-icon]')) {
    if (!visible(el)) continue
    if (el.classList.contains('codicon')) {
      const name = [...el.classList].find(c => c.startsWith('codicon-'))
      if (name) icons.add(name)
    } else if (el.tagName === 'IMG') {
      icons.add(`img: ${clean(el.getAttribute('alt')) || (el.getAttribute('src') ?? '').split('/').pop().split('?')[0].replace(/[-.][0-9a-f]{8,}(?=\.)/, '')}`)
    } else if (el.hasAttribute('data-icon')) {
      icons.add(`icon: ${el.getAttribute('data-icon')}`)
    } else {
      const named = [...el.classList].find(c => /^(lucide|tabler-icon|icon)-/.test(c))
      const label = clean(el.getAttribute('aria-label'))
      if (named) icons.add(named)
      else if (label) icons.add(`svg: ${label}`)
    }
  }
  const svgCount = [...document.querySelectorAll('svg')].filter(visible).length

  const strings = new Set()
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = clean(node.textContent)
    if (!text || !node.parentElement || !visible(node.parentElement)) continue
    if (node.parentElement.closest('script,style,noscript')) continue
    strings.add(text.slice(0, 120))
  }
  for (const el of document.querySelectorAll('input[placeholder],textarea[placeholder],[data-placeholder]')) {
    if (visible(el)) strings.add(`placeholder: ${clean(el.getAttribute('placeholder') ?? el.getAttribute('data-placeholder'))}`)
  }
  const numbers = [...strings].filter(s => /\d/.test(s))

  const sorted = set => [...set].sort()
  return {
    testids: sorted(testids),
    controls: sorted(controls),
    handlers,
    icons: sorted(icons),
    svgCount,
    strings: sorted(strings),
    numbers: numbers.sort()
  }
}
