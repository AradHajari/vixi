// "Ask Vixi" launch prompts: from Siri / the Action Button (App Intent, via PhoneKit.takePendingAsk) and from the
// tavix://ask?text=… deep link (Shortcuts "Open URL", Back Tap, widgets). Pure helpers; the screens do the sending.
export const MAX_ASK = 4000;

/** Trims, collapses nothing inside, caps the length. null when there is nothing to ask. */
export function cleanAsk(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const t = raw.replace(/\u0000/g, "").trim();
  return t ? t.slice(0, MAX_ASK) : null;
}

/** The question in tavix://ask?text=… (also ?q=), hermes:// too; null for any other URL. */
export function askTextFromUrl(url: string): string | null {
  const m = /^(?:tavix|hermes):\/\/(?:\/)?ask\/?(?:\?([^#]*))?(?:#.*)?$/i.exec(url.trim());
  if (!m) return null;
  const q = new URLSearchParams(m[1] ?? "");
  return cleanAsk(q.get("text") ?? q.get("q"));
}

/** In-app path for a deep link or Spotlight/Siri URL: `/?ask=…` (Home prefills the composer) or null. */
export function askPathFor(url: string): string | null {
  const t = askTextFromUrl(url);
  return t ? `/?ask=${encodeURIComponent(t)}` : null;
}
