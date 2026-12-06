// The brand names the visible-copy guards look for (vixi/desktop, vixi/web): shipped text naming either fails.
export const NOUS = /\bNous\b(?! (?:avons|n['’]avons)\b)/
// "Hermes" as a product name: not model ids ("Hermes 4", "Hermes-4-70B"), identifiers ("HermesDesktop"),
// paths or handles ("@hermes", "x.Hermes"), or header names ("X-Hermes-Session-Token").
export const HERMES = /(?<![@/.\w-])Hermes(?![\w]|\s?-?\d)/
