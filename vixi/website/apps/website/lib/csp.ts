// Content-Security-Policy for the web app (/app). Built per request by proxy.ts (nonce + runtime API/edge hosts).
// Stripe entries follow https://docs.stripe.com/security/guide#content-security-policy (Stripe.js; no Link: our
// SetupIntents are card-only, wallets arrive as cards). Nothing else third-party is allowed. Tested in payments.test.ts.

export const STRIPE_CSP = {
  script: ["https://js.stripe.com", "https://*.js.stripe.com"],
  frame: ["https://js.stripe.com", "https://*.js.stripe.com", "https://hooks.stripe.com"],
  connect: ["https://api.stripe.com"],
  img: ["https://*.stripe.com"],
};

function origin(u: string | null | undefined): string | null {
  if (!u) return null;
  try { return new URL(u).origin; } catch { return null; }
}
const wsOrigin = (o: string) => o.replace(/^http/, "ws");

/**
 * `workspace`: the workspace dock may embed pages the user pins (sandboxed iframes). Images are NOT relaxed. Scripts stay exactly as strict (nonce + strict-dynamic + Stripe only); framing us stays denied.
 */
export const WORKSPACE_CSP = { frame: ["https:"] };

/**
 * Images: our own origin, data:, blob: (authenticated chat files), Stripe's, and our own hosts. Never `https:`: an image URL
 * in an answer can come from a page the agent read, and loading it would leak data in the URL with no click (review H3).
 * Keep in step with OWN_IMAGE_HOSTS in image-src.ts.
 */
export const OWN_IMG_SOURCES = ["https://tavix.dev", "https://*.tavix.dev"];

export function appCsp(opts: { nonce: string; apiUrl: string | null; edgeUrl: string | null; scriptHashes: string[]; dev?: boolean; workspace?: boolean }): string {
  const api = origin(opts.apiUrl);
  const edge = origin(opts.edgeUrl);
  // Without a configured edge URL the client learns it from /v1/config at runtime, so it can't be pinned here.
  // Loopback only: the app talks to the Vixi node on this computer (software factory bridge, token-gated, CORS-limited to the app origin).
  const connect = ["'self'", ...(api ? [api] : []), ...(edge ? [edge, wsOrigin(edge)] : ["https:", "wss:"]), ...STRIPE_CSP.connect, "http://127.0.0.1:*", "http://localhost:*"];
  const directives: Record<string, string[]> = {
    "default-src": ["'self'"],
    // 'strict-dynamic': scripts Next loads (and Stripe.js, loaded by a trusted script) run; hosts are the CSP2 fallback.
    // 'wasm-unsafe-eval': the file preview's PDF.js decodes JBIG2/JPEG 2000 images (most scanned PDFs) with WebAssembly.
    // It allows compiling WebAssembly only, not eval() (desktop's Tauri CSP has it too).
    "script-src": ["'self'", `'nonce-${opts.nonce}'`, "'strict-dynamic'", "'wasm-unsafe-eval'", ...opts.scriptHashes, ...STRIPE_CSP.script, ...(opts.dev ? ["'unsafe-eval'"] : [])],
    // Inline style attributes (SSR) are needed by React; no third-party stylesheets.
    "style-src": ["'self'", "'unsafe-inline'"],
    // Chat files are fetched with the bearer and shown from blob: URLs (docs/FILES.md §2); data: for inline images.
    // The edge also serves shared-file previews (/s/<token>, docs/FILES.md §6) straight to <img>/<video>/<audio>.
    "img-src": ["'self'", "data:", "blob:", ...STRIPE_CSP.img, ...OWN_IMG_SOURCES, ...(edge ? [edge] : [])],
    "media-src": ["'self'", "blob:", ...(edge ? [edge] : [])],
    "font-src": ["'self'"],
    "connect-src": connect,
    // youtube-nocookie: a title card's click-to-play trailer (docs/MEDIA.md), YouTube's privacy-enhanced embed only.
    "frame-src": [...STRIPE_CSP.frame, "https://www.youtube-nocookie.com", ...(opts.workspace ? WORKSPACE_CSP.frame : [])],
    "worker-src": ["'self'", "blob:"],
    "object-src": ["'none'"],
    "base-uri": ["'self'"],
    "form-action": ["'self'"],
    "frame-ancestors": ["'none'"],
  };
  return Object.entries(directives).map(([k, v]) => `${k} ${[...new Set(v)].join(" ")}`).join("; ");
}

/**
 * Content-Security-Policy for every other page (the public site, sign-in, OAuth callbacks): same origin as /app, so the
 * session in localStorage is in reach of any script that runs here (QA item 125). These pages are prerendered (static
 * params), so a per-request nonce can't reach their inline Next scripts; inline stays allowed, but nothing loads from
 * another origin, and the page can only talk to ourselves and the runtime API/edge. No Stripe, no frames from elsewhere.
 */
export function siteCsp(opts: { apiUrl: string | null; edgeUrl: string | null; dev?: boolean }): string {
  const api = origin(opts.apiUrl);
  const edge = origin(opts.edgeUrl);
  const directives: Record<string, string[]> = {
    "default-src": ["'self'"],
    "script-src": ["'self'", "'unsafe-inline'", ...(opts.dev ? ["'unsafe-eval'"] : [])],
    "style-src": ["'self'", "'unsafe-inline'"],
    "img-src": ["'self'", "data:", "blob:", ...OWN_IMG_SOURCES, ...(edge ? [edge] : [])],
    "media-src": ["'self'", "blob:", ...(edge ? [edge] : [])],
    "font-src": ["'self'"],
    "connect-src": ["'self'", ...(api ? [api] : []), ...(edge ? [edge, wsOrigin(edge)] : ["https:", "wss:"]), ...(opts.dev ? ["ws:"] : [])],
    "frame-src": ["'self'"],
    "worker-src": ["'self'", "blob:"],
    "object-src": ["'none'"],
    "base-uri": ["'self'"],
    "form-action": ["'self'"],
    "frame-ancestors": ["'none'"],
  };
  return Object.entries(directives).map(([k, v]) => `${k} ${[...new Set(v)].join(" ")}`).join("; ");
}
