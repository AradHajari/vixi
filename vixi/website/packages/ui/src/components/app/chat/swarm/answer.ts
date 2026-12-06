// Answering an approval, the one rule set every card uses (docs/handoffs/subagent-tree/ui.md §3.2).
// - `confirmOnDevice`: the installed apps ask for Face ID / Touch ID / Hello before "Allow" leaves a card that moves money,
//   merges, releases, signs or deletes (the server's `sensitive`, a `hold` card, else the word check below). The root chat's
//   card (chat.tsx `answer`) and every helper card call it, so a helper's ask is never a way around the device check.
// - `answerHelperAsk`: a helper's ask at any depth, from any view. Helpers run in the background, so the root turn is almost
//   always over when they ask: the swarm route (`POST runs/<id>/approvals`) is the main path. Only a tab that follows the
//   ask's root turn live right now uses the chat route (`POST /v1/runs/<chat run>/approval`), falling back to the swarm route
//   when that turn is gone (404 run_not_found). 404 not_pending / 409 = someone or something answered it first.
// - `markAnsweredHere` / `useAnsweredHere`: which asks this screen (this tab or window, any of its views) sent an answer for,
//   so a card someone answered on another screen says so instead of reading as if it was tapped here.
import { useSyncExternalStore } from "react";
import { stripHelperLabel, type ApprovalChoice, type HermesClient, type SwarmApproval } from "@hermes/client";
import type { Host } from "../../../../platform/host";

/* ---------------- answered on this screen ---------------- */

const SENT_KEEP = 500;
const sentHere = new Set<string>();
const sentSubs = new Set<() => void>();
/** This screen is sending (`on`) an answer for the ask, or took it back (the send failed or was cancelled). */
export function markAnsweredHere(requestId: string, on = true): void {
  if (!requestId || sentHere.has(requestId) === on) return;
  if (on) {
    sentHere.add(requestId);
    if (sentHere.size > SENT_KEEP) sentHere.delete(sentHere.values().next().value as string);
  } else sentHere.delete(requestId);
  for (const f of [...sentSubs]) f();
}
export const answeredHere = (requestId: string | null | undefined): boolean => !!requestId && sentHere.has(requestId);
function subscribeSent(f: () => void) {
  sentSubs.add(f);
  return () => { sentSubs.delete(f); };
}
/** Did a view on this screen answer this ask? Re-renders when that changes. */
export function useAnsweredHere(requestId: string | null | undefined): boolean {
  return useSyncExternalStore(subscribeSent, () => answeredHere(requestId), () => false);
}

/**
 * A person's answer (Allow / Deny, not the timer, Auto or an expiry) that no view on this screen sent: it was given on
 * another screen. Cards then read "Answered on another screen" rather than an "Allowed once" nobody tapped here.
 */
export function answeredElsewhere(o: { human: boolean; via?: string | null; here: boolean }): boolean {
  return o.human && !o.here && o.via !== "timer" && o.via !== "auto";
}

/** Words that make an Allow need the device check when the server did not say (`sensitive` absent on older servers). */
export const NATIVE_CHECK = /\b(pay|payment|checkout|purchase|buy|merge|release|deploy|sign|cancel|delete|transfer|wire|send money)\b/i;

/** The fields the device check reads: a root card (UiApproval) and a helper ask (SwarmApproval) both have them. */
export interface DeviceCheckable {
  hold?: unknown;
  sensitive?: boolean | null;
  description?: string | null;
  command?: string | null;
}

/** Does Allow on this card need Face ID / Touch ID / Hello (on a host that has it)? */
export function needsDeviceCheck(a: DeviceCheckable): boolean {
  if (a.hold === true) return true;
  if (typeof a.sensitive === "boolean") return a.sensitive;
  // A helper's description may still carry "Helper “<goal>” on <device>:" (a goal that says "deploy" is not the action).
  return NATIVE_CHECK.test(`${stripHelperLabel(a.description ?? "")} ${a.command ?? ""}`);
}

/**
 * The native check before an Allow. True = go on (no check needed, or the person confirmed); false = they cancelled or
 * the device said no. Deny never needs it (call this only for an Allow).
 */
export async function confirmOnDevice(host: Pick<Host, "caps" | "approve">, a: DeviceCheckable, title: string): Promise<boolean> {
  if (!host.caps.nativeApproval || !host.approve || !needsDeviceCheck(a)) return true;
  try {
    const r = await host.approve({ title, body: stripHelperLabel(a.description ?? "") || a.command || undefined });
    return r !== null && r !== "deny";
  } catch {
    return false;   // the sheet failed: never allow without it
  }
}

export type HelperAnswer = "ok" | "elsewhere" | "error" | "cancelled";
export type HelperChoice = Extract<ApprovalChoice, "once" | "session" | "deny">;

export interface AnswerDeps {
  client: Pick<HermesClient, "answerApproval"> & { swarm: Pick<HermesClient["swarm"], "approve"> };
  host: Pick<Host, "caps" | "approve">;
  /** Re-reads the run snapshot (the store settles the card from it, and from the approval.responded event). */
  store: { reload(runId: string): void };
  /** The API run id of the root turn this tab follows live right now (null = none). */
  liveRunId?: string | null;
  /** Or ask: does this tab follow that root turn live right now? (wins over `liveRunId`) */
  followLive?: (chatRunId: string) => boolean;
  /** The device sheet's title ("Confirm with your device"). */
  confirmTitle?: string;
  /** A real failure (network, 5xx): the caller toasts it. Not called for "elsewhere". */
  onError?: (e: unknown) => void;
}

const status = (e: unknown): number | null => (e && typeof e === "object" && typeof (e as { status?: unknown }).status === "number" ? (e as { status: number }).status : null);

/**
 * Answers a helper's approval ask. `a.runId` is the swarm run the ask belongs to. Resolves:
 * - "ok": sent; the card shows the answer once the event / snapshot settles it (`run.resolved`);
 * - "elsewhere": it was no longer waiting (another screen, the timer or Auto answered it, or it expired);
 * - "cancelled": the device check was cancelled, nothing was sent;
 * - "error": it could not be sent (`onError` got the error); the card stays open.
 */
export async function answerHelperAsk(deps: AnswerDeps, a: SwarmApproval & { runId: string }, choice: HelperChoice, reason?: string): Promise<HelperAnswer> {
  if (choice !== "deny" && !(await confirmOnDevice(deps.host, a, deps.confirmTitle ?? "Confirm with your device"))) return "cancelled";
  const reload = () => { try { deps.store.reload(a.runId); } catch { /* best effort */ } };
  const chatRun = typeof a.chat_run_id === "string" && a.chat_run_id ? a.chat_run_id : null;
  const live = !!chatRun && (deps.followLive ? deps.followLive(chatRun) : deps.liveRunId === chatRun);
  if (live && chatRun) {
    try {
      const r = await deps.client.answerApproval(chatRun, choice, a.request_id, typeof a.generation === "number" ? a.generation : undefined, choice === "deny" ? reason : undefined);
      reload();
      return r.ok ? "ok" : "elsewhere";
    } catch (e) {
      // The turn ended under us (404 run_not_found) or the route doesn't know this ask: the swarm route settles any open ask.
      const s = status(e);
      if (s !== 404 && s !== 405 && s !== 400) { reload(); deps.onError?.(e); return "error"; }
    }
  }
  try {
    await deps.client.swarm.approve(a.runId, a.request_id, choice, choice === "deny" ? reason : undefined);
    reload();
    return "ok";
  } catch (e) {
    reload();
    const s = status(e);
    if (s === 404 || s === 409) return "elsewhere";
    deps.onError?.(e);
    return "error";
  }
}
