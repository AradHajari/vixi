"use client";
// Approval card (approval.request), one of the thread cards (.vc): what will happen as the title (the server's `what`,
// localised), the command in a small terminal block, then Deny (ghost) and Allow (the one ink button). A wider grant is a
// quiet checkbox next to them, not a third button: "Allow in Auto from now on" on an Auto-mode card in an Auto chat, else
// "Always allow" when the server offers it (never for sensitive cards), else "Allow for this chat"; ticked, Allow sends
// that choice. The answer crossfades into a one-line result in the same cell, so nothing moves. A `hold` card (a
// destructive delete beyond the cloud workspace, or on the person's own computer; UX-DEV-7) swaps Allow for the
// payments-style hold button, and the installed apps then ask for Face ID / Touch ID / Hello (chat.tsx `answer`); it
// never offers a chat-wide or permanent grant. An expired card offers "Ask again". A helper's card says who asks and where
// in the helper tree (`HelperPath`), and settles with the store's one list of helper asks: answered by the timer or Auto,
// it reads how it ended; a person's answer that no view on this screen sent reads "Answered on another screen".
import { useEffect, useRef, useState } from "react";
import { findApproval, resolvedAsk, type ApprovalChoice, type ResolvedAsk } from "@hermes/client";
import { alwaysAsks } from "@hermes/protocol";
import type { UiApproval } from "../../../lib/chat";
import { useT } from "../../i18n/provider";
import { Spinner, cx } from "../../ui";
import { HoldToApprove } from "./live/hold";
import { ToolGlyph, UiGlyph } from "./tool-icons";
import { useSwarm } from "./swarm/context";
import { TimerPill, useCardTimer } from "./answer-timer";
import { answeredElsewhere, markAnsweredHere, useAnsweredHere } from "./swarm/answer";
import { AskDone, AskFrom, CmdBlock, coderAskTitle, isInstructionsWrite, ltrIsolate, useAskAgain } from "./swarm/helper-approval-card";

/** What the person picked: an upstream choice, or "auto" = turn this Auto key on, then allow once. */
export type ApprovalAnswer = ApprovalChoice | "auto";

/** The third button of a card, or null (Deny · Allow once only). */
export function thirdChoice(a: Pick<UiApproval, "autoKey" | "choices">, autoChat: boolean): "auto" | "always" | "session" | null {
  if (a.autoKey && autoChat && !alwaysAsks(a.autoKey)) return "auto";   // paying can't be allowed in Auto (owner rule 2026-11-22)
  if (a.choices.includes("always")) return "always";
  if (a.choices.includes("session")) return "session";
  return null;
}

/** A helper's card the chat still shows as waiting, once the store says how it ended (another screen, the timer, Auto). */
type CardState = UiApproval["state"] | "elsewhere";
function settledState(r: ResolvedAsk): { state: CardState; scope?: "session" } {
  const choice = r.choice ?? null;
  const st = r.state === "answered" ? (!choice ? "elsewhere" : choice === "deny" ? "denied" : "allowed") : r.state;
  if (st === "allowed") return r.via === "timer" ? { state: "timer" } : r.via === "auto" ? { state: "auto" } : choice === "always" ? { state: "always" } : choice === "session" ? { state: "approved", scope: "session" } : { state: "approved" };
  return { state: st };
}

/** `elsewhere`: the chat learned the card was answered somewhere else without knowing how (say so instead of "expired"). */
export function ApprovalCard({ a, onAnswer, autoChat = false, elsewhere = false }: { a: UiApproval; onAnswer: (c: ApprovalAnswer) => void; autoChat?: boolean; elsewhere?: boolean }) {
  const t = useT("app.chat.approval");
  const ts = useT("app.chat.swarm");
  const { state: swarm } = useSwarm();
  const open = a.state === "pending" || a.state === "sending";
  const settled = a.helper && a.requestId && open ? resolvedAsk(swarm, a.requestId) : null;
  const shown = elsewhere ? { state: "elsewhere" as CardState } : settled ? settledState(settled) : { state: a.state as CardState };
  // A helper's ask that a person answered with no view on this screen sending it (the "sending" state below marks this
  // card's own answers) was answered on another screen, whether this card showed it waiting or only arrives settled
  // (the run's journal fills the thread once the root turn is over): the helper's own cards read the same, so every copy
  // of one ask says the same thing. The timer's and Auto's answers keep their words (`answeredElsewhere`).
  const here = useAnsweredHere(a.requestId);
  const [seenSent, setSeenSent] = useState(a.state === "sending");
  const sent = a.state === "sending" ? true : a.state === "pending" ? false : seenSent;
  if (sent !== seenSent) setSeenSent(sent);
  const human = shown.state === "approved" || shown.state === "always" || shown.state === "denied";
  const other = !!a.helper && answeredElsewhere({ human, via: settled?.via, here: here || sent });
  const state: CardState = other ? "elsewhere" : shown.state;
  const was = useRef(a.state);
  useEffect(() => {
    const prev = was.current;
    was.current = a.state;
    if (!a.requestId) return;
    if (a.state === "sending") markAnsweredHere(a.requestId);
    else if (prev === "sending" && a.state === "pending") markAnsweredHere(a.requestId, false);
  }, [a.state, a.requestId]);
  const waiting = state === "pending" || state === "sending";
  const busy = state === "sending";
  const ok = state === "approved" || state === "always" || state === "auto" || state === "timer";
  const tt = useT("app.chat.timer");
  const timer = useCardTimer(a.requestId, state === "pending");
  // A write to AGENTS.md / CLAUDE.md / SOUL.md / .cursorrules: says why it waits, no command block, Allow once / Deny only.
  const protectedWrite = isInstructionsWrite(a.what);
  const command = protectedWrite ? "" : a.command;
  const kind = protectedWrite ? t("protected.why") : command ? t("runCommand") : t("needsOk");
  const headline = a.what ? t(`what.${a.what.id}`, { target: ltrIsolate(a.what.target ?? "") }) : (coderAskTitle(a.description, a.helper?.memberId, t) ?? a.description ? a.description.charAt(0).toLocaleUpperCase() + a.description.slice(1) : a.description);
  const third = protectedWrite ? null : thirdChoice(a, autoChat);
  const notInAuto = !!(a.autoKey && autoChat && !alwaysAsks(a.autoKey));
  const thirdLabel = third === "auto" ? t("allowInAuto") : third === "always" ? t("alwaysAllow") : third === "session" ? t("allowForChat") : "";
  const scope = settled ? shown.scope : a.scope;
  const result = state === "approved" && scope === "auto" ? "allowedInAuto" : state === "approved" && scope === "session" ? "session" : state;
  // Who asks and where: the store's copy of a helper's ask has the tree path (wire §14.1); the event's own fields otherwise.
  const ask = a.helper ? { ...(a.requestId ? findApproval(swarm, a.requestId)?.approval : null), request_id: a.requestId ?? "", member_id: a.helper.memberId, goal: a.helper.goal, node: a.helper.node, runId: a.helper.runId } : null;
  // An expired card ran nothing: "Ask again" asks for that step again: a helper that still works is told to retry it,
  // otherwise Vixi gets the message (useAskAgain).
  const again = useAskAgain(a.helper?.runId ?? null, a.helper?.memberId ?? null, headline || a.command || kind);
  const [wider, setWider] = useState(false);
  const waitedHere = useRef(false);
  if (waiting) waitedHere.current = true;
  // Answered: one quiet line, never a card (the command's own line says the rest).
  if (!waiting) {
    const text = state === "timer" ? tt("approvedAfter", { seconds: a.timerAfter ?? 20 }) : state === "elsewhere" ? ts("team.answeredElsewhere") : t(`result.${result as "approved" | "always" | "denied" | "expired" | "session" | "allowedInAuto" | "auto"}`);
    return (
      <>
        <AskDone tone={ok ? "ok" : state === "elsewhere" ? "none" : "bad"} text={text} detail={headline || undefined} vanish={ok} seen={waitedHere.current}
          testids={{ card: "approval-card", result: "approval-result" }} state={state} ask={a.helper ? a.requestId ?? undefined : undefined} cardRef={timer.ref} />
        {(state as string) === "expired" && again && (
          <button type="button" className="btn btn-secondary btn-sm ms-6" disabled={again.busy} data-testid="approval-ask-again" onClick={again.onClick}>
            {again.busy && a.helper && <Spinner className="size-4" label={t("sending")} />}{t("askAgain")}
          </button>
        )}
      </>
    );
  }
  return (
    <div
      ref={timer.ref} data-testid="approval-card" data-state={state} data-ask={a.helper ? a.requestId ?? undefined : undefined} tabIndex={a.helper ? -1 : undefined} role="group" aria-label={headline ? t("groupLabel", { kind, description: headline }) : kind}
      className="card vc vx-rise"
    >
      <div className="vc-head">
        <span className="tile" aria-hidden><ToolGlyph name={protectedWrite ? "file" : command ? "terminal" : "key"} /></span>
        <div className="vc-head-text" title={a.what ? a.description : undefined}>
          <p className="vc-title" data-testid="approval-headline">{headline || kind}</p>
          {(protectedWrite || notInAuto) && <p className="vc-sub">{protectedWrite ? kind : ""}{protectedWrite && notInAuto ? " · " : ""}{notInAuto ? t("notInAuto") : ""}</p>}
        </div>
        <TimerPill view={timer.view} />
      </div>
      {(a.overLimit || a.helper || command) && (
        <div className="vc-body">
          {/* A paid tool call past the chat's spend limit: said plainly, no prices (costs live in Settings → Usage). */}
          {a.overLimit && <p className="text-fs-13 leading-[18px] text-danger-text" data-testid="approval-cost-over">{t("costOver")}</p>}
          {ask && <div data-testid="approval-helper"><AskFrom a={ask as never} /></div>}
          {command && <CmdBlock command={command} testid="approval-command" />}
        </div>
      )}
      <div className="vc-foot ct-stack">
        <div className={cx("vc-acts flex min-w-0 items-center justify-end gap-2", !waiting && "is-gone")}>
          {third && !a.hold && (
            <label className="vc-check">
              <input type="checkbox" checked={wider} disabled={busy || !waiting} onChange={(e) => setWider(e.target.checked)} data-testid={`approval-${third}`} />
              <span>{thirdLabel}</span>
            </label>
          )}
          <div className="vc-btns">
            <button type="button" className="btn btn-ghost" disabled={busy || !waiting} onClick={() => onAnswer("deny")}>{t("deny")}</button>
            {a.hold ? (
              <HoldToApprove label={t("holdToAllow")} busy={busy} onConfirm={() => onAnswer("once")} />
            ) : (
              <button type="button" className="btn btn-primary" disabled={busy || !waiting} onClick={() => onAnswer(wider && third ? third : "once")} data-testid="approval-allow">
                {busy && <Spinner className="size-4" label={t("sending")} />}{t("allowOnce")}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
