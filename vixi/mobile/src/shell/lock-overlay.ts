import tokens from '../../../brand/tokens.json'

/**
 * A full-screen cover over the agent page until the user passes Face ID / fingerprint. Styles
 * are inline and scoped to a shadow root so the web app's CSS cannot reach them.
 */
export function showLock(verify: () => Promise<boolean>): Promise<void> {
  const dark = window.matchMedia('(prefers-color-scheme: dark)').matches
  const palette = dark ? tokens.color.dark : tokens.color.light
  const host = document.createElement('div')
  host.setAttribute('data-vixi-lock', '')
  host.style.cssText = 'position:fixed;inset:0;z-index:2147483647;'
  const root = host.attachShadow({ mode: 'closed' })
  const font = `"${tokens.type.text.family}",-apple-system,system-ui,sans-serif`
  root.innerHTML = `
    <style>
      .wrap{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;
        background:${palette.paper};color:${palette.ink};font-family:${font};padding:24px;text-align:center}
      h1{font-family:"${tokens.type.display.family}",${font};font-weight:${tokens.type.display.weight};letter-spacing:${tokens.type.display.tracking};font-size:28px;margin:0}
      button{appearance:none;border:0;border-radius:${tokens.radius.control}px;min-height:52px;padding:0 28px;font:500 17px ${font};
        background:${palette.ink};color:${palette.paper}}
    </style>
    <div class="wrap" role="dialog" aria-modal="true" aria-label="Vixi is locked">
      <h1>Vixi is locked</h1>
      <button type="button">Unlock</button>
    </div>`
  document.documentElement.append(host)
  const button = root.querySelector('button')

  return new Promise((resolve) => {
    const attempt = async () => {
      if (await verify()) {
        host.remove()
        resolve()
      }
    }
    button?.addEventListener('click', () => void attempt())
    void attempt()
  })
}
