// "Edit" on a message that was not sent: its text and attachments go back into the composer of that chat.
import type { OutboxFile } from "./trust/outbox";
import { draftKey } from "./trust/outbox";

export interface Prefill {
  text: string; files: OutboxFile[];
  /** A suggested prompt (a card chip): it takes the place of the previous suggestion while that is still unedited. */
  suggestion?: boolean;
}
const held = new Map<string, Prefill>();
const listeners = new Set<() => void>();

export function setPrefill(sessionId: string | null, p: Prefill) {
  const k = draftKey(sessionId);
  const cur = p.suggestion ? undefined : held.get(k);
  // Two edits in a row keep both, in order (a suggestion replaces whatever is waiting).
  held.set(k, cur ? { text: [cur.text, p.text].filter(Boolean).join("\n"), files: [...cur.files, ...p.files] } : p);
  listeners.forEach((l) => l());
}
/** Takes (and clears) what is waiting for this chat's composer, or null. */
export function takePrefill(sessionId: string | null): Prefill | null {
  const k = draftKey(sessionId);
  const p = held.get(k) ?? null;
  held.delete(k);
  return p;
}
export const hasPrefill = (sessionId: string | null) => held.has(draftKey(sessionId));
export const subscribePrefill = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
