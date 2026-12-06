// Approve / Deny from a web push notification (apps/website/public/sw.js). The service worker has no token, so a button
// only opens the chat with `?approve=<id>&choice=once|deny`; the chat page then answers the matching card through the
// same path the card's own buttons use (chat.tsx `answer`: the edge route, which attaches the approval proof).
// Never for money: a payment, a merge, a deletion or any card that needs Face ID / Touch ID / Hello only opens.
import type { UiApproval, UiMessage } from "./chat";
import { needsDeviceCheck } from "../components/app/chat/swarm/answer";

export type NoticeChoice = "once" | "deny";
export interface NoticeApproval { id: string; choice: NoticeChoice }

/** The `?approve=` request of a notification click, or null. `id` = the card's request id (a helper's ask) or run id. */
export function noticeApproval(params: Pick<URLSearchParams, "get">): NoticeApproval | null {
  const id = params.get("approve");
  const c = params.get("choice");
  if (!id || id.length > 200 || (c !== "once" && c !== "deny")) return null;
  return { id, choice: c };
}

/** Kinds of card a notification button never answers (the server's `kind` on a sensitive card). */
const MONEY = new Set(["payment", "money"]);

/** May a notification button answer this card? Only a pending, ordinary card: never money or a device-checked one. */
export function noticeMayAnswer(a: Pick<UiApproval, "state" | "kind" | "cost" | "sensitive" | "hold" | "description" | "command" | "overLimit">): boolean {
  if (a.state !== "pending") return false;
  if (a.kind && MONEY.has(a.kind)) return false;
  if (a.cost || a.overLimit) return false;
  return !needsDeviceCheck(a);
}

/** The card a notification's `?approve=<id>` means: the pending card with that request id, else the one pending card of
 *  that run (a chat's own wait). `blocked` = found but a button may not answer it (it stays for the person to see). */
export function findNoticeCard(messages: readonly UiMessage[], id: string): { msgId: string; card: UiApproval; blocked: boolean } | null {
  let byRun: { msgId: string; card: UiApproval } | null = null;
  let runCount = 0;
  for (const m of messages) {
    for (const a of m.approvals ?? []) {
      if (a.state !== "pending") continue;
      if (a.requestId === id) return { msgId: m.id, card: a, blocked: !noticeMayAnswer(a) };
      if (a.runId === id) { runCount++; byRun = { msgId: m.id, card: a }; }
    }
  }
  // More than one card waiting in that run: the notice does not say which, so none is answered.
  if (!byRun || runCount !== 1) return null;
  return { ...byRun, blocked: !noticeMayAnswer(byRun.card) };
}
