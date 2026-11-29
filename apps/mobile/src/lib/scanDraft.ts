// Hand-off from the scanner screen to whichever composer opened it: the scanned pages (local files, not uploaded yet),
// an optional starting prompt and the suggestion chips. The composer takes it once; nothing is sent until the user
// presses send. Module-level so it survives the scanner screen closing.
import { useSyncExternalStore } from "react";
import type { PickedFile } from "./useAttachments";
import type { Suggestion } from "./scan";

export interface ScanDraft {
  files: PickedFile[];
  /** Starting text for the message (a scanned code's first suggestion), or empty to let the user choose a chip. */
  text: string;
  suggestions: Suggestion[];
}

let draft: ScanDraft | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export const setScanDraft = (d: ScanDraft) => { draft = d; emit(); };
export const peekScanDraft = () => draft;
/** Takes the draft (once). */
export function takeScanDraft(): ScanDraft | null {
  const d = draft;
  if (d) { draft = null; emit(); }
  return d;
}
export function useHasScanDraft(): boolean {
  return useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l); }; }, () => draft !== null, () => false);
}
