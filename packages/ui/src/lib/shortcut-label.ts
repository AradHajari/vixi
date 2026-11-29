// Keyboard shortcut labels as each platform writes them: ⌘⇧O on Apple devices, Ctrl+Shift+O elsewhere (the handlers
// accept metaKey or ctrlKey, so both are true to what the keyboard does).

/** Apple keyboard? Call after mount (navigator is not there during server rendering). */
export const isApplePlatform = (nav: Pick<Navigator, "platform" | "userAgent"> | undefined = typeof navigator === "undefined" ? undefined : navigator) =>
  !!nav && /Mac|iPhone|iPad/.test(nav.platform || nav.userAgent);

/** "⌘⇧O" / "Ctrl+Shift+O" for a ⌘/Ctrl (+Shift) + key shortcut. */
export function shortcutLabel(key: string, opts: { shift?: boolean; mac: boolean }): string {
  const k = key.toUpperCase();
  return opts.mac ? `⌘${opts.shift ? "⇧" : ""}${k}` : `Ctrl+${opts.shift ? "Shift+" : ""}${k}`;
}
