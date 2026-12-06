// The system Back button (Android) closes the topmost open layer first: sheet, menu, drawer, overlay, modal. Each layer
// that closes on Escape registers here while it is open; the shell asks `handleBack()` before going back in history.
import { useEffect, useRef } from "react";

const stack: Array<{ close: () => void }> = [];

/** Registers an open layer (last in, first closed). Returns the remover; calling it again is a no-op. */
export function pushBack(close: () => void): () => void {
  const entry = { close };
  stack.push(entry);
  return () => { const i = stack.indexOf(entry); if (i >= 0) stack.splice(i, 1); };
}

/** Closes the top layer. False when nothing is open (the shell then navigates back). */
export function handleBack(): boolean {
  const top = stack.pop();
  if (!top) return false;
  top.close();
  return true;
}

/** What `useBackClose` does in its effect: while open, one entry; React's cleanup removes it. */
export function armBack(open: boolean, close: () => void): (() => void) | undefined {
  return open ? pushBack(close) : undefined;
}

/**
 * While `open`, Back closes this layer (the latest `close` is used). `key`: what the layer shows. A new key re-arms the
 * entry, so a layer that stays open while its content changes (a helper's chat going up to its parent on Back) owns one
 * Back entry for every thing it shows, not just the first.
 */
export function useBackClose(open: boolean, close: () => void, key?: unknown): void {
  const ref = useRef(close);
  ref.current = close;
  useEffect(() => armBack(open, () => ref.current()), [open, key]);
}
