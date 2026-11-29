// Shortcuts bridge (iOS): run a user's saved Shortcut by name, optionally with text input. Works on a free Apple account
// because it is only the shortcuts:// URL scheme. Which shortcuts exist is the user's choice; Vixi's review card
// still gates anything outward-facing before this is called.
export function runShortcutUrl(name: string, input?: string): string | null {
  const n = name.trim();
  if (!n || n.length > 200) return null;
  const q = new URLSearchParams({ name: n });
  if (input != null && input !== "") { q.set("input", "text"); q.set("text", input.slice(0, 8000)); }
  // URLSearchParams encodes spaces as "+", which Shortcuts reads literally; use %20.
  return `shortcuts://run-shortcut?${q.toString().replace(/\+/g, "%20")}`;
}

/** Same, but Shortcuts returns to Vixi AI afterwards (x-callback-url). */
export function runShortcutCallbackUrl(name: string, input: string | undefined, returnTo = "tavix://"): string | null {
  const base = runShortcutUrl(name, input);
  if (!base) return null;
  return `shortcuts://x-callback-url/run-shortcut?${base.split("?")[1]}&x-success=${encodeURIComponent(returnTo)}&x-cancel=${encodeURIComponent(returnTo)}&x-error=${encodeURIComponent(returnTo)}`;
}
