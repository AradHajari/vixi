// "Continue in a new chat" on the phone (docs/handoffs/context/DESIGN.md UX-2; web chat.tsx continueNew): the full chat
// hands its summary and the request that did not fit to the new chat screen, which sends it once, on open.
import { continueMessage } from "@hermes/client";
import { trf } from "@/i18n";
import { continueFrom, type Turn } from "./turns";

export interface PendingContinue { text: string; title: string }
let pending: PendingContinue | null = null;

/** What the new chat sends first, and its title; null when the full chat has no request before `turnId`. */
export function buildContinue(turns: Turn[], turnId: string, title: string | null | undefined): PendingContinue | null {
  const c = continueFrom(turns, turnId);
  if (!c) return null;
  const name = (title?.trim() || c.ask).slice(0, 60).trim();
  return { text: continueMessage({ title: title ?? null, summary: c.summary, recent: c.recent, ask: c.ask }), title: trf("{title} (continued)", { title: name }) };
}

export function setPendingContinue(p: PendingContinue | null) { pending = p; }
/** The new chat screen takes it once. */
export function takePendingContinue(): PendingContinue | null { const p = pending; pending = null; return p; }
