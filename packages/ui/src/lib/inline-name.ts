// The rules behind renaming in place (components/app/inline-name.tsx), kept free of React so they can be tested.

/** What a commit should save: the trimmed text, or null when nothing should be sent (empty, spaces only, unchanged). */
export function renameTarget(text: string, current: string): string | null {
  const next = text.trim();
  return next && next !== current ? next : null;
}

/**
 * Save a name optimistically: `show(next)` at once, then `show(null)` (back to the saved name) when `save` rejects.
 * Resolves true when saved. Never rejects (the caller of `save` shows the error).
 */
export async function saveOptimistic(next: string, save: (next: string) => Promise<void>, show: (name: string | null) => void): Promise<boolean> {
  show(next);
  try {
    await save(next);
    return true;
  } catch {
    show(null);
    return false;
  }
}
