import type { Messages } from "@vixi/ui/lib/i18n/format";

/**
 * The part of a locale's dictionary the browser needs: what client components read through useT() (nav, header,
 * footer, demos, interactive visuals, auth forms…). Page copy that only Server Components render (about, docs,
 * pricing, legal pages, use-case and audience pages, metadata) stays on the server, which keeps it out of every
 * page's HTML payload. A client component that starts reading a new namespace must add it here; a missing key
 * logs `[i18n] missing message` in the browser (the e2e crawls fail on console errors).
 */
const FULL = [
  "common", "header", "nav", "footer", "brand", "auth", "marketing", "brandMark", "copy", "useCasePage", "status", "pageVisuals",
  "plans", "browserSetup",
] as const;

/**
 * The demo scripts (the largest part of the dictionary) ship only with the pages that play demos: those pages
 * wrap their content in <DemoMessages> (components/i18n/demo-messages.tsx).
 */
export const DEMO_NAMESPACES = ["demos", "work"] as const;

/** namespace → the sub-keys the client reads (`*` = every child, then the listed fields) */
const PARTIAL: Record<string, string[][]> = {
  landing: [["gallery"]],
  integrations: [["browser"], ["apps"], ["groups"], ["connect"]],
  useCases: [["*", "title"]],
  audiences: [["*", "label"], ["*", "navLine"]],
  teams: [["demo"], ["runs"]], // /teams product demos and recorded runs (components/work)
};

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

function pick(src: unknown, path: string[], out: Obj) {
  if (!isObj(src) || !path.length) return;
  const [head, ...rest] = path;
  for (const k of head === "*" ? Object.keys(src) : [head]) {
    if (!(k in src)) continue;
    if (!rest.length) { out[k] = src[k]; continue; }
    const child = (isObj(out[k]) ? out[k] : (out[k] = {})) as Obj;
    pick(src[k], rest, child);
  }
}

/** The demo namespaces only (for <DemoMessages>). */
export function demoMessages(messages: Messages): Messages {
  const m = messages as Obj;
  return Object.fromEntries(DEMO_NAMESPACES.filter((ns) => ns in m).map((ns) => [ns, m[ns]])) as Messages;
}

export function clientMessages(messages: Messages): Messages {
  const m = messages as Obj;
  const out: Obj = {};
  for (const ns of FULL) if (ns in m) out[ns] = m[ns];
  for (const [ns, paths] of Object.entries(PARTIAL)) {
    if (!isObj(m[ns])) continue;
    const dest: Obj = {};
    for (const p of paths) pick(m[ns], p, dest);
    out[ns] = dest;
  }
  return out as Messages;
}
