"use client";
// One message of the thread: your ink bubble (with attachments above it), or Vixi's turn: text and tool groups in the
// order they happened, approvals, payments, and one status slot at the end that crossfades into the turn footer.
import { isSelfHosted } from "../../../lib/edition";
import { Fragment, memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { installSharedClock } from "../../../lib/shared-clock";
import Link from "../../../platform/router";
import { planDef } from "@hermes/protocol";
import type { ApprovalChoice, Payment } from "@hermes/client";
import { approvalSlots, compactionSlots, CONTEXT_FULL_CODE, planOf, settlePlan, turnParts, type ContextMark, type UiApproval, type UiAttachment, type UiMessage } from "../../../lib/chat";
import { dedupeThought, runningCall, setupCalls, workedFor } from "../../../lib/chat-ui";
import { describeTool, thoughtPreview } from "@hermes/client";
import { useT } from "../../i18n/provider";
import { useDeviceOnline } from "../use-devices";
import { cx } from "../../ui";
import { FilePreview, useFileUrl } from "../files-ui";
import { FileChip } from "./file-chip";
import { DeviceMark, type DeviceDirectory } from "./device-mark";
import { Markdown } from "../markdown-lazy";
import { PaymentCard } from "../payments";
import { paymentAfterPart } from "../../../lib/payments";
import { ApprovalCard, type ApprovalAnswer } from "./approval-card";
import { PlanCard } from "./plan-card";
import { useSmoothText } from "./reveal";
import { CopyChip } from "./tool-details";
import { StatusMark, UiGlyph } from "./tool-icons";
import { Collapse, isTerminalCall, LineMark, SetupRows, SetupSteps, ToolGroup } from "./tools";
import { callCommand, foldApprovals } from "./approval-fold";
import { ActionChip, useActionChip } from "./live/action-chip";
import { ConnectCard } from "./connect-card";
import { lazyPart } from "../../lazy-part";
import { Skeleton } from "../../ui";
// Live (generated UI) cards: split out of the first load (sf3-bundle), prefetched on idle.
const LiveCard = lazyPart(async () => (await import("./live/card")).LiveCard, <Skeleton className="h-32 w-full rounded-[12px]" />);
import { useLiveIndex } from "./live/context";
import { withCards } from "./live/logic";
import { withRuns } from "../../../lib/swarm-ui";
import { useSwarm } from "./swarm/context";
import { RunQuestions } from "./swarm/run-card";
import { ChangesCard } from "./changes";
import { FilesTray } from "./files-tray";
installSharedClock();   // one page clock for every endless working animation (lib/shared-clock.ts)

/**
 * An approval card that folds into its command (S2): shown as itself until `folded`; then, if it was on screen, its height
 * closes smoothly (Collapse) and it leaves; a card that arrives folded (history, reload) never renders.
 */
function FoldAway({ folded, children }: { folded: boolean; children: React.ReactNode }) {
  const [gone, setGone] = useState(folded);
  const [closing, setClosing] = useState(false);
  useEffect(() => {
    if (!folded) { setGone(false); setClosing(false); return; }
    if (gone) return;
    const r = requestAnimationFrame(() => setClosing(true));
    const t = setTimeout(() => setGone(true), 600);
    return () => { cancelAnimationFrame(r); clearTimeout(t); };
  }, [folded, gone]);
  if (folded && gone) return null;
  if (!folded) return <>{children}</>;
  return <Collapse open={!closing}>{children}</Collapse>;
}

/* ---------------- you ---------------- */

const isImage = (a: UiAttachment) => (a.mime ?? "").startsWith("image/") || /\.(png|jpe?g|gif|webp|heic|avif)$/i.test(a.name);

/** A sent file: the fresh local preview, else the stored thumbnail (images). Opens the in-app preview. */
function SentFile({ a }: { a: UiAttachment }) {
  const remote = useFileUrl(isImage(a) && !a.local ? a.id : "", { thumb: true });
  const [open, setOpen] = useState(false);
  return (
    <>
      <FileChip name={a.name} mime={a.mime} size={a.size} thumbUrl={a.local ?? remote.url ?? undefined} onOpen={a.id ? () => setOpen(true) : undefined} />
      {open && <FilePreview items={[{ id: a.id, name: a.name, mime: a.mime, size: a.size }]} onClose={() => setOpen(false)} />}
    </>
  );
}

/** Edit on one of your earlier messages (upstream /rewind). Stable callbacks keyed by message id. (Forking a chat lives under
 *  the answer: AssistantProps.onFork.) */
export interface UserEditProps {
  /** Edit and resend: the chat continues from here with the new text (later turns leave this chat). Absent: not offered. */
  onEdit?: (msgId: string, text: string) => void;
}

/**
 * `markDevice`: show "From <device>" under the bubble (only in chats more than one device wrote in). Plain values, not an
 * element, so the memo holds while the assistant streams: `devices` only changes once the names have loaded.
 */
export const UserMessage = memo(function UserMessage({ m, markDevice, thisDevice, devices, onEdit }: { m: UiMessage; markDevice?: boolean; thisDevice?: string | null; devices?: DeviceDirectory | null } & UserEditProps) {
  const t = useT("app.chat.edit");
  const files = m.attachments ?? [];
  const [editing, setEditing] = useState(false);
  // Cancelling an edit puts focus back on the Edit button it came from (not nowhere).
  const editBtn = useRef<HTMLButtonElement>(null);
  const backToEdit = useRef(false);
  useEffect(() => { if (!editing && backToEdit.current) { backToEdit.current = false; editBtn.current?.focus(); } }, [editing]);
  // A card click goes to Vixi as one compact line; here it is a small chip, not the raw line.
  const chip = useActionChip(m.content);
  if (m.teamNote) return <TeamNote text={m.content} />;
  if (chip && !files.length) return <ActionChip chip={chip} />;
  // Only text can be sent again as it was (files were part of that turn): editing a message with files is not offered.
  const edit = onEdit && !files.length && m.content ? onEdit : undefined;
  if (editing && edit) return <EditBubble m={m} onCancel={() => { backToEdit.current = true; setEditing(false); }} onSend={(text) => { setEditing(false); edit(m.id, text); }} />;
  return (
    <li className="ct-user vx-rise" data-role="user">
      {files.length > 0 && <div className="ct-user-files">{files.map((a) => <SentFile key={a.id} a={a} />)}</div>}
      {m.content && (
        <div className="ct-user-row">
          <div className="ct-acts" data-testid="user-actions">
            <CopyChip text={m.content} testid="copy-message" />
            {edit && (
              <button ref={editBtn} type="button" className="icon-btn icon-btn-sm" onClick={() => setEditing(true)} aria-label={t("edit")} title={t("editTitle")} data-testid="edit-message">
                <UiGlyph name="edit" />
              </button>
            )}
          </div>
          <div data-testid="user-text" className="ct-bubble">{m.content}</div>
        </div>
      )}
      {markDevice && m.fromDevice && <DeviceMark deviceId={m.fromDevice} thisDevice={thisDevice ?? null} dir={devices ?? null} />}
    </li>
  );
});

/** In a helper's transcript: what the lead (or the run's budget) told this helper. Small and muted, never a user bubble. */
function TeamNote({ text }: { text: string }) {
  const t = useT("app.chat.swarm");
  return (
    <li className="flex justify-center" data-role="team-note" data-testid="team-note">
      <p className="ct-note line-clamp-4" title={text}>
        <span className="font-medium">{t("teamUpdate")}:</span> {text}
      </p>
    </li>
  );
}

/** Your message in place as a text box: Enter (or Send) sends it again from this point, Esc cancels. */
function EditBubble({ m, onCancel, onSend }: { m: UiMessage; onCancel: () => void; onSend: (text: string) => void }) {
  const t = useT("app.chat.edit");
  const [text, setText] = useState(m.content);
  const box = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 320)}px`;
  }, [text]);
  useLayoutEffect(() => { const el = box.current; if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } }, []);
  const ready = text.trim().length > 0;
  const submit = () => { if (ready) onSend(text.trim()); };
  return (
    <li className="ct-user vx-fade" data-role="user" data-editing>
      <form className="ct-edit" onSubmit={(e) => { e.preventDefault(); submit(); }} data-testid="edit-form">
        <label className="sr-only" htmlFor={`edit-${m.id}`}>{t("editLabel")}</label>
        <textarea
          id={`edit-${m.id}`} ref={box} rows={1} value={text} onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            const composing = e.nativeEvent.isComposing || e.keyCode === 229;
            if (e.key === "Enter" && !e.shiftKey && !composing) { e.preventDefault(); submit(); }
            else if (e.key === "Escape" && !composing) { e.preventDefault(); onCancel(); }
          }}
        />
        <div className="mt-2 flex flex-wrap items-center justify-end gap-2">
          <p className="me-auto px-1 text-fs-13 text-muted">{t("editHint")}</p>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onCancel}>{t("cancel")}</button>
          <button type="submit" className="btn btn-primary btn-sm" disabled={!ready} data-testid="edit-send">{t("send")}</button>
        </div>
      </form>
    </li>
  );
}

/* ---------------- Vixi ---------------- */

/** The thought text, following the newest words while it streams unless the reader scrolls up. */
function ThoughtBody({ text, live }: { text: string; live: boolean }) {
  const body = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const pinned = useRef(0);   // where we last scrolled it ourselves: a position above it is the reader scrolling up
  useLayoutEffect(() => {
    const el = body.current;
    if (!el) return;
    // The scroll event arrives a frame late; a delta landing before it must not drag the reader back down.
    if (el.scrollTop < pinned.current - 24) follow.current = false;
    if (follow.current) { el.scrollTop = el.scrollHeight; pinned.current = el.scrollTop; }
  }, [text]);
  return (
    <div
      ref={body} className="ct-thought-body" data-testid="thought-body" data-md={!live || undefined}
      onScroll={(e) => { const el = e.currentTarget; follow.current = el.scrollHeight - el.clientHeight - el.scrollTop < 24; }}
    >{live ? text : <Markdown text={text} blocks />}</div>
  );
}

/** What the model is thinking about right now, in a few words: its latest bold title ("**Analyzing the request**"), else
 *  the first words of its latest paragraph. */
export function latestThoughtPeek(text: string): string {
  const paras = text.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  for (let i = paras.length - 1; i >= 0; i--) {
    const m = /^(?:\*\*|__)(.+?)(?:\*\*|__)\s*$/m.exec(paras[i]!.split("\n")[0]!) ?? /^#{1,6}\s+(.+)$/.exec(paras[i]!.split("\n")[0]!);
    if (m) return thoughtPreview(m[1]!);
  }
  return paras.length ? thoughtPreview(paras[paras.length - 1]!) : "";
}

/**
 * A finished turn's thinking: one quiet "Thought <first words>" line at the top that opens to all of it. (While the turn
 * runs, the thinking is the live row at the bottom of the turn instead: LiveRow.)
 */
const ThinkingPanel = memo(function ThinkingPanel({ text: raw, setup, setupCount = 0 }: { text: string; setup?: React.ReactNode; setupCount?: number }) {
  const text = useMemo(() => dedupeThought(raw), [raw]);
  const t = useT("app.chat.message");
  const tt = useT("app.chat.tools");
  const [open, setOpen] = useState(false);
  const id = useId();
  const first = thoughtPreview(text);
  return (
    <div className="ct-steps vx-rise" data-testid="thought" data-live={false}>
      <button type="button" className="ct-line" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)} title={open ? t("hideThinking") : t("showThinking")}>
        <LineMark status="done" />
        <span className="shrink-0">{t("thought")}</span>
        {setupCount > 0 && <span className="ct-line-dur">· {tt("setup.steps", { count: setupCount })}</span>}
        {!open && first && <span className="ct-line-peek">{first}</span>}
        <UiGlyph name="chevron" className="ct-chev" strokeWidth={2} />
      </button>
      <Collapse open={open} id={id}>
        <div className="py-1"><ThoughtBody text={text} live={false} />{setup}</div>
      </Collapse>
    </div>
  );
});

/**
 * A compaction as its own step, like a terminal or browser block (owner 2026-11-27): the compact glyph, "Compacted
 * conversation", running (spinner, while Vixi summarizes) or done, and it opens to what Vixi kept. Never a bubble.
 */
export function CompactionBlock({ running, summary, continued, fallback }: { running: boolean; summary?: string | null; continued?: boolean; fallback?: boolean }) {
  const t = useT("app.chat.context");
  const [open, setOpen] = useState(false);
  const id = useId();
  const can = !running && !!summary;
  const title = running ? t("compacting") : continued ? t("continued") : t("compacted");
  const inner = (
    <>
      <span className="ct-line-lead">{running ? <StatusMark status="running" className="size-3.5" /> : <UiGlyph name="compact" className="size-4" />}</span>
      <span className={cx("ct-line-text", running && "vx-sheen")}>{title}</span>
      {can && <UiGlyph name="chevron" className="ct-chev" strokeWidth={2} />}
    </>
  );
  return (
    <div className="ct-steps ct-compaction vx-rise" data-testid="compaction" data-status={running ? "running" : "done"}>
      <div className="ct-line-row">
        {can ? (
          <button type="button" className="ct-line" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)} title={open ? t("hideSummary") : t("showSummary")} data-testid="compaction-line">{inner}</button>
        ) : <p className="ct-line" data-testid="compaction-line">{inner}</p>}
      </div>
      {can && (
        <Collapse open={open} id={id}>
          <div className="ct-context-body" data-testid="context-summary">
            <p className="ct-context-note">{continued ? t("continuedNote") : t("note")}{fallback ? ` ${t("fallback")}` : ""}</p>
            <div className="ct-context-summary"><Markdown text={summary!} blocks /></div>
          </div>
        </Collapse>
      )}
    </div>
  );
}

/**
 * The chat's context (UX-1): one quiet divider where Vixi summarized the messages above it (they stay, read-only), or
 * where a chat continued from a full one starts. It opens to what Vixi kept, so you can see and check it.
 */
export const ContextDivider = memo(function ContextDivider({ mark }: { mark: ContextMark }) {
  return (
    <li className="ct-context" data-testid="context-divider">
      <CompactionBlock running={false} summary={mark.summary} continued={mark.continued} fallback={mark.fallback} />
    </li>
  );
});

export interface AssistantProps {
  m: UiMessage;
  payments?: Payment[];
  /** Stable callbacks (keyed by message id) so finished turns don't re-render while another streams. */
  onAnswer: (msgId: string, a: UiApproval, c: ApprovalAnswer) => void;
  /** The chat is on Auto: Auto-mode cards offer "Allow in Auto from now on". */
  autoChat?: boolean;
  onRetry: (msgId: string) => void;
  /** Continue a turn a restart cut off (the instance resumes it; nothing is re-sent). */
  onContinue?: (msgId: string) => void;
  /** The chat is full (UX-2): open a new chat that starts with this one's summary and this turn's request. */
  onContinueNew?: (msgId: string) => void;
  canRetry: boolean;
  /** "Fork chat from here": a new chat holding the conversation up to and including this answer. Absent: not offered (the chat is
   *  running, or the answer was summarized away). */
  onFork?: (msgId: string) => void;
  /** Vixi is still waking: a turn with nothing yet says so instead of "Thinking…". */
  waking?: boolean;
}

/** What the error card says, and its button, for a turn the instance closed (`m.notice`) or one that just failed. */
export function errorCard(m: UiMessage): { text: "restarted" | "partial" | "automationStopped" | "wentWrong" | null; action: "continue" | "retry" | "plans" | "newChat" | null } {
  // The plan's daily AI allowance is used up: the server's own words (why, when it resets), and the plans, never Retry.
  if (m.errorCode === "plan_limit") return { text: m.error ? null : "wentWrong", action: "plans" };
  // The chat is full even after summarizing (UX-2): plain words and one tap into a new chat; Retry would fail the same way.
  if (m.errorCode === CONTEXT_FULL_CODE) return { text: null, action: "newChat" };
  // The person's own sign-out / quit / update stopped it: `m.error` says so (localized runFailed.<cause>), then Continue.
  if (m.stopCause && m.error) return { text: null, action: "continue" };
  switch (m.notice) {
    case "interrupted": return { text: "restarted", action: "continue" };
    case "partial": return { text: "partial", action: "retry" };
    case "automation": return { text: "automationStopped", action: null };
    case "notRun": return { text: "wentWrong", action: "retry" };
    default: return { text: m.error ? null : "wentWrong", action: "retry" };
  }
}

/**
 * The chat's computer went offline in the middle of a turn: the card names it, follows the device store, and offers what
 * works now. While it is away that is the Devices page; the moment it is back, "Try again" (the same Retry as any failed
 * turn). Only rendered for a live turn of the chat page (`offlineDevice` is set there), so the app context is present.
 */
function OfflineDeviceCard({ device, onRetry }: { device: { id: string; name: string }; onRetry?: () => void }) {
  const t = useT("app.chat.message");
  const back = useDeviceOnline(device.id) === true;
  return (
    <div className="ct-error vx-rise flex-wrap" role="alert" data-testid="node-offline-card" data-back={back || undefined}>
      <UiGlyph name="alert" />
      <p>
        {t("nodeOffline.text", { name: device.name })}{" "}
        <span className="text-muted" role="status">
          {back ? t("nodeOffline.back") : t("nodeOffline.waiting")}
        </span>
      </p>
      {back && onRetry
        ? <button type="button" className="btn btn-secondary btn-sm shrink-0" data-testid="node-offline-retry" onClick={onRetry}>{t("retry")}</button>
        : <Link href="/app/devices" className="btn btn-secondary btn-sm shrink-0" data-testid="node-offline-devices">{t("nodeOffline.devices")}</Link>}
    </div>
  );
}

const SUMMARIZING_AFTER_MS = 400;

/** True once `on` has held for `ms`: a state that lasts a moment never flashes on screen. */
function useHeld(on: boolean, ms: number): boolean {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (!on) { setHeld(false); return; }
    const timer = setTimeout(() => setHeld(true), ms);
    return () => clearTimeout(timer);
  }, [on, ms]);
  return on && held;
}

export const AssistantTurn = memo(function AssistantTurn({ m, payments, onAnswer, onRetry: retry, onContinue: resume, onContinueNew, canRetry, onFork, autoChat = false, waking = false }: AssistantProps) {
  const t = useT("app.chat.message");
  const tc = useT("app.chat.context");
  const tg = useT("app.nav.gate");
  const tb = useT("app.billing");
  const tf = useT("app.chat.edit");
  const onRetry = canRetry ? () => retry(m.id) : undefined;
  const card = errorCard(m);
  const cardAction = card.action === "continue" ? (canRetry && resume ? () => resume(m.id) : undefined)
    : card.action === "newChat" ? (canRetry && onContinueNew ? () => onContinueNew(m.id) : undefined)
    : card.action === "retry" ? onRetry : undefined;
  const full = m.errorCode === CONTEXT_FULL_CODE;
  const plansLabel = m.upgradeTo ? tb("plan.upgradeTo", { plan: planDef(m.upgradeTo).name }) : tb("plans");
  const live = m.status === "streaming";
  const { length, revealing } = useSmoothText(m.content, live, m.status === "stopped" || m.status === "error", m.replayed ?? 0);
  const working = live || revealing;
  // Tools appear when the text before them has been revealed, so the order never shuffles.
  // Live cards render where their ui_show call was (latest state across the whole chat); ui_* calls are never rows.
  // A result asking for a connection gets a Connect card right after its tool group (connect-card.tsx).
  const { byCall, connect } = useLiveIndex();
  // delegate_task calls that opened a swarm run become its Run card (swarm/run-card.tsx).
  const { index: runs } = useSwarm();
  const parts = useMemo(() => {
    const tools = length >= m.content.length ? m.tools : m.tools.filter((t) => t.textOffset <= length);
    const live = withCards(turnParts({ content: m.content.slice(0, length), tools, compactions: m.compactions }), byCall, (c) => connect.get(c.id)?.ask ?? null);
    return withRuns(live, runs, (p) => (p.kind === "tools" ? p.calls : null), (p, calls, key) => ({ ...p, calls, key } as typeof p));
  }, [m.content, m.tools, m.compactions, length, byCall, connect, runs]);
  const paid = useMemo(() => paymentAfterPart(parts, payments), [parts, payments]);
  const partShapes = useMemo(() => parts.map((p) => (p.kind === "text" ? p : { kind: p.kind, ids: p.kind === "tools" ? p.calls.map((c) => c.id) : [p.callId] })), [parts]);
  // Each approval card stays where it was raised (after the steps that asked), however much follows it.
  const slots = useMemo(() => (m.approvals?.length ? approvalSlots(m.approvals, partShapes, m.tools) : []), [m.approvals, partShapes, m.tools]);
  // Each live compaction stays where it ran in the turn so later text and tool steps appear below it in order.
  const compSlots = useMemo(() => (m.compactions?.length ? compactionSlots(m.compactions, partShapes, m.tools) : []), [m.compactions, partShapes, m.tools]);
  // S2: an answered command card folds into its finished terminal card as a quiet status ("Allowed once"); a card seen
  // here first collapses away smoothly (Collapse), one that arrives answered (history, reload) never renders as a card.
  const folded = useMemo(() => foldApprovals(m.approvals ?? [], m.tools, isTerminalCall), [m.approvals, m.tools]);
  const answeredBy = useMemo(() => {
    const byCall = new Map<string, UiApproval>();
    for (const [k, id] of folded) byCall.set(id, m.approvals![k]!);
    return byCall;
  }, [folded, m.approvals]);
  const approvalsAt = (i: number) => m.approvals?.flatMap((a, k) => {
    if (slots[k] !== i) return [];
    return [<FoldAway key={`${a.runId}:${a.requestId}`} folded={folded.has(k)}><ApprovalCard a={a} autoChat={autoChat} onAnswer={(c) => onAnswer(m.id, a, c)} /></FoldAway>];
  });
  // A running command whose OK is asked in a card draws no terminal card of its own: the card is the one place.
  const heldCalls = useMemo(() => {
    const out = new Set<string>();
    for (const a of m.approvals ?? []) {
      if (a.state !== "pending" && a.state !== "sending") continue;
      const want = a.command.replace(/\s+/g, " ").trim();
      for (const c of m.tools) if (c.status === "running" && isTerminalCall(c) && want && callCommand(c) === want) out.add(c.id);
    }
    return out;
  }, [m.approvals, m.tools]);
  const pendingApproval = m.approvals?.some((a) => a.state === "pending" || a.state === "sending");
  // A compaction that turns out to need no summary ends in a blink: "Summarizing…" shows only once it really takes time.
  const summarizing = useHeld(live && !!m.compacting && !pendingApproval, SUMMARIZING_AFTER_MS);
  const compactionsAt = (i: number) => m.compactions?.flatMap((c, k) => {
    if (compSlots[k] !== i) return [];
    if (c.running && !summarizing) return [];
    return [<CompactionBlock key={c.id} running={c.running && summarizing} />];
  });
  const run = runningCall(m.tools.filter((t) => !describeTool(t.name, t.args, t.preview).quiet));
  // Pure setup lookups (tools, skills, a memory read) are not rows: one quiet line counts them, and opens to each.
  const setup = useMemo(() => setupCalls(m.tools), [m.tools]);
  const plan = useMemo(() => settlePlan(planOf(m), m.status), [m.plan, m.tools, m.status]);
  const waiting = !!pendingApproval;
  const hasText = m.content.trim().length > 0;
  const paymentWaiting = payments?.some((p) => p.status === "proposed" || p.status === "requires_action");
  const tail = parts[parts.length - 1];
  const busy = working && !waiting && !paymentWaiting;
  // Where the turn says what it is doing: the last group of steps is its own live line (tools.tsx), text being written
  // has the caret; otherwise (before the first words, between a card and the next step, waiting on you) the line below.
  const writing = busy && !run && tail?.kind === "text";
  // The one live row at the bottom of the turn (owner 2026-11-27: a single calm spinner, "Thinking… <what about> >", never
  // the mascot): shown whenever Vixi works and nothing on screen says so already (no running step, no text being written,
  // no card waiting on the person, no compaction block running). Its spinner stays mounted for the whole turn and the row
  // only fades, so the rotation is one continuous compositor animation, never restarted by a stream chunk.
  const thinkingText = m.thinking && live ? m.thinking : "";
  const peek = useMemo(() => (thinkingText && m.thinkingLive === true ? latestThoughtPeek(dedupeThought(thinkingText)) : ""), [thinkingText, m.thinkingLive]);
  const [thoughtOpen, setThoughtOpen] = useState(false);
  const thoughtId = useId();
  const liveRow = busy && !summarizing && !writing && !run;
  const liveLabel = waking && !hasText && !m.tools.length ? tg("wakingTitle") : t("thinking");
  // How it ended, next to the actions: "Stopped", "Didn’t finish", "Vixi restarted…", or how long it worked.
  let note: React.ReactNode = null;
  let pinned = false;
  if (!working) {
    const worked = workedFor(m);
    if (m.status === "error") note = <span className="text-danger-text">{t("didntFinish")}</span>;
    else if (m.status === "stopped") {
      pinned = true;
      const why = m.stopReason;
      note = <span data-testid="stopped">{why ? t("stoppedBecause", { reason: why.kind === "text" ? why.text : t(`stopReason.${why.kind}`) }) : t("stopped")}</span>;
    } else if (m.resumed) { pinned = true; note = <span data-testid="resumed">{t("restartedResumed")}</span>; }
    else if (worked) note = <span data-testid="worked-for">{worked}</span>;
  }
  // The DOM status follows what you see: "streaming" until the reveal has caught up.
  const shownStatus = m.status === "done" && revealing ? "streaming" : m.status;

  return (
    <li className="ct-turn vx-rise" data-role="assistant" data-status={shownStatus}>
      {plan.length > 0 && <PlanCard items={plan} live={live} />}
      {m.thinking && !working && <ThinkingPanel text={m.thinking} setupCount={setup.length} setup={setup.length > 0 ? <SetupRows calls={setup} turnCalls={m.tools} live={live} /> : undefined} />}
      <div data-testid="assistant-text" className="ct-text" data-streaming={working}>
        {approvalsAt(-1)}
        {compactionsAt(-1)}
        {setup.length > 0 && (!m.thinking || working) && <SetupSteps calls={setup} turnCalls={m.tools} live={live} />}
        {parts.map((p, i) => (
          <Fragment key={p.key}>
            {p.kind === "text" ? (
              <Markdown text={p.text} streaming={writing && i === parts.length - 1} blocks reply={m.content} />
            ) : p.kind === "card" ? (
              <LiveCard callId={p.callId} />
            ) : p.kind === "connect" ? (
              <ConnectCard callId={p.callId} />
            ) : p.kind === "run" ? (
              <RunQuestions runId={p.runId} />
            ) : (
              <ToolGroup calls={p.calls} turnCalls={m.tools} live={live && !waiting && !paymentWaiting} last={i === parts.length - 1} answered={answeredBy} held={heldCalls} />
            )}
            {/* Approvals come from a tool: they sit right after the steps that asked, before the text that follows. */}
            {approvalsAt(i)}
            {/* Compactions stay in place where they happened, so later text and steps render underneath them. */}
            {compactionsAt(i)}
            {/* A payment card sits right after the step that proposed it, not below the final text. */}
            {paid.after.get(i)?.map((p) => <PaymentCard key={p.id} p={p} />)}
          </Fragment>
        ))}
        {!m.compactions?.length && (summarizing || m.compactedLive) && <CompactionBlock running={summarizing} />}
      </div>
      {approvalsAt(parts.length)}
      {paid.trailing.map((p) => <PaymentCard key={p.id} p={p} />)}
      {m.status === "error" && !working && m.errorCode === "node_offline" && m.offlineDevice && <OfflineDeviceCard device={m.offlineDevice} onRetry={onRetry} />}
      {m.status === "error" && !working && !(m.errorCode === "node_offline" && m.offlineDevice) && (
        <div className={cx("ct-error vx-rise", full && "ct-error-stack", card.action === "plans" && "ct-error-plan")} role="alert" data-testid={full ? "context-full" : undefined}>
          <UiGlyph name="alert" />
          <p data-notice={m.notice}>{full ? tc("full") : card.text ? t(card.text) : m.error}</p>
          {card.action === "plans" && !isSelfHosted() && <Link href="/app/billing" className="btn btn-secondary btn-sm shrink-0" data-testid="plan-limit-cta">{plansLabel}</Link>}
          {cardAction && (
            <button type="button" className="btn btn-secondary btn-sm shrink-0" onClick={cardAction} data-testid={full ? "continue-new-chat" : undefined}>
              {full ? tc("continueNew") : t(card.action === "continue" ? "continue" : "retry")}
            </button>
          )}
        </div>
      )}
      {/* Files this turn changed, with Undo/Redo (docs/CODING.md). */}
      {!working && m.content && <FilesTray text={m.content} />}
      {!working && <ChangesCard turnId={m.id} />}
      {/* One 28 px slot under the reply: the live line while Vixi works, the actions (copy, retry) once it is done. They
          crossfade in place, so the growing text never pushes anything and nothing jumps when the turn ends. */}
      <div className="ct-tail ct-stack">
        <div className={cx("ct-line-row", !liveRow && "is-off")} data-tone={working ? "work" : "done"}>
          {working && (thinkingText ? (
            <button type="button" className="ct-line" data-testid="turn-status" aria-live="off" aria-expanded={thoughtOpen} aria-controls={thoughtId}
              onClick={() => setThoughtOpen(!thoughtOpen)} title={thoughtOpen ? t("hideThinking") : t("showThinking")}>
              <LineMark status="running" />
              <span className="ct-line-text shrink-0 vx-sheen">{liveLabel}</span>
              {peek && <span className="ct-line-peek" data-testid="thinking-peek">{peek}</span>}
              <UiGlyph name="chevron" className="ct-chev" strokeWidth={2} />
            </button>
          ) : (
            <p className="ct-line" data-testid="turn-status" aria-live="off">
              <LineMark status="running" />
              <span className="ct-line-text vx-sheen">{liveLabel}</span>
            </p>
          ))}
        </div>
        <div className={cx("ct-acts", working && "is-off")} data-pinned={pinned || undefined} data-testid="turn-actions">
          {!working && (
            <>
              {hasText && <CopyChip text={m.content} label={t("copy")} />}
              {onRetry && m.status !== "error" && (
                <button type="button" className="icon-btn icon-btn-sm" onClick={onRetry} aria-label={t("retry")} title={t("retry")}>
                  <UiGlyph name="retry" />
                </button>
              )}
              {onFork && m.status !== "error" && hasText && (
                <button type="button" className="icon-btn icon-btn-sm" onClick={() => onFork(m.id)} aria-label={tf("fork")} title={tf("forkTitle")} data-testid="fork-chat">
                  <UiGlyph name="branch" />
                </button>
              )}
              {note && <span className="ct-acts-note">{note}</span>}
            </>
          )}
        </div>
      </div>
      {/* The live thinking opens under its row (formatted as it streams), and goes when the turn ends. */}
      {working && thinkingText && <Collapse open={thoughtOpen && liveRow} id={thoughtId}><div className="pb-1"><ThoughtBody text={dedupeThought(thinkingText)} live={false} /></div></Collapse>}
    </li>
  );
});
