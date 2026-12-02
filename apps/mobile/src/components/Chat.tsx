// Chat thread pieces (docs/design/SYSTEM.md "Chat thread"): your message is an ink bubble (20 px, 6 px tail corner);
// Vixi's answer has no avatar and no bubble, just one quiet status line on top (the live step while it works, then a
// neutral "Done"), then text and steps in the order they happened, cards (approvals, payments...) and a quiet row of
// message actions (long-press an answer or a bubble for the full menu). The list sticks to the bottom while streaming
// only when you're at the bottom, with a round scroll-to-latest button floating above the composer.
import { Ionicons } from "@expo/vector-icons";
import { formatDuration, type ApprovalChoice, type Payment } from "@hermes/client";
import { parseConnectLine, parseUiAction } from "@hermes/protocol";
import * as Clipboard from "expo-clipboard";
import { usePathname } from "expo-router";
import { forwardRef, Fragment, memo, type ReactElement, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { Alert, FlatList, Pressable, StyleSheet, Text, View, type NativeScrollEvent, type NativeSyntheticEvent } from "react-native";
import Animated, { FadeIn, FadeOut, LinearTransition, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { CONTEXT_FULL_CODE, settlePlan, statusLine, stoppedLabel, turnParts, workedMs, type Turn, type TurnApproval } from "@/lib/turns";
import type { DeviceLabel } from "@/lib/deviceNames";
import { DURATION, motion, REDUCED_MOTION } from "@/lib/motion";
import { paymentAfterPart } from "@/lib/payments";
import { useSmoothText } from "@/lib/useSmoothText";
import { colors, depth, font, radius, size, space, themed, weight } from "@/theme";
import { rise } from "./chat/anim";
import { ApprovalCard } from "./chat/ApprovalCard";
import { useFoldedApprovals } from "./chat/useFoldedApprovals";
import { AttachmentThumb } from "./chat/FileCard";
import { DoneLine, Shimmer } from "./chat/Status";
import { ThinkingPanel } from "./chat/ThinkingPanel";
import { CONTEXT_COPY, ContextDivider } from "./chat/ContextDivider";
import { ToolGroup } from "./chat/ToolGroup";
import { PlanCard, planOf } from "./chat/PlanCard";
import { nt } from "./chat/notices";
import { ActionChip, LiveCard, splitCalls, useLive } from "./chat/live";
import { ConnectCard, ConnectChip } from "./chat/ConnectCard";
import { RunCard, RunQuestions } from "./chat/RunCard";
import { ChangesCard } from "./chat/ChangesCard";
import { noteLiveApprovals, useSwarmState } from "@/lib/swarm";
import { assignRuns } from "@hermes/client";
import { Markdown } from "./Markdown";
import { ChatSessionContext } from "@/lib/chatSession";
import { PaymentCard } from "./PaymentCard";
import { openAnswerReport } from "@/lib/trust/reportStore";
import { CheckMark, Menu, Press, Sheet, SheetOption, tap } from "./ui";
import { tr } from "@/i18n";
import { useHeld } from "@/lib/held";

export { ApprovalCard } from "./chat/ApprovalCard";
export { Composer } from "./chat/Composer";
export { ToolGroup } from "./chat/ToolGroup";

/** Tool calls of a turn as one compact group (kept for older callers). */
export function StepPills({ steps, onOpenBrowser }: { steps: Turn["steps"]; onOpenBrowser?: (callId: string) => void }) {
  if (!steps.length) return null;
  return <ToolGroup calls={steps} onOpenBrowser={onOpenBrowser} />;
}

/** Delivery caption under a message that was typed with no signal: waiting, sending, or not sent (Retry / Delete). */
function Delivery({ t, onRetry, onDiscard, onEdit }: { t: Turn; onRetry?: (id: string) => void; onDiscard?: (id: string) => void; onEdit?: (id: string) => void }) {
  if (!t.delivery) return null;
  if (t.delivery === "failed") {
    return (
      <View style={styles.delivery} testID="delivery-failed">
        <Ionicons name="alert-circle" size={14} color={colors.danger} />
        <Text style={[styles.deliveryText, { color: colors.dangerText }]}>Not sent</Text>
        <Pressable onPress={() => { tap(); onRetry?.(t.id); }} hitSlop={8} accessibilityLabel="Retry sending" testID="delivery-retry"><Text style={styles.deliveryLink}>Retry</Text></Pressable>
        {onEdit ? <Pressable onPress={() => { tap(); onEdit(t.id); }} hitSlop={8} accessibilityLabel="Edit this message" testID="delivery-edit"><Text style={styles.deliveryLink}>Edit</Text></Pressable> : null}
        <Pressable onPress={() => { tap(); onDiscard?.(t.id); }} hitSlop={8} accessibilityLabel="Delete this message" testID="delivery-delete"><Text style={[styles.deliveryLink, { color: colors.dangerText }]}>Delete</Text></Pressable>
      </View>
    );
  }
  return (
    <View style={styles.delivery} testID={`delivery-${t.delivery}`} accessibilityLiveRegion="polite">
      <Ionicons name={t.delivery === "sending" ? "arrow-up-circle-outline" : "time-outline"} size={13} color={colors.textFaint} />
      <Text style={styles.deliveryText}>{t.delivery === "sending" ? "Sending…" : t.delivery === "blocked" ? "Waiting on an earlier message that wasn't sent" : "Waiting for signal · will send automatically"}</Text>
      {t.delivery === "queued" || t.delivery === "blocked" ? <Pressable onPress={() => { tap(); onDiscard?.(t.id); }} hitSlop={8} accessibilityLabel="Cancel this message" testID="delivery-cancel"><Text style={styles.deliveryLink}>Cancel</Text></Pressable> : null}
    </View>
  );
}

/** Long-press on one of your sent messages: Edit (send it again from here; later messages are replaced), Branch from here
 *  (a new chat with everything before it), Copy. */
function UserActions({ t, open, onClose, onEdit, onBranch }: { t: Turn; open: boolean; onClose: () => void; onEdit?: (t: Turn) => void; onBranch?: (t: Turn) => void }) {
  const pick = (f: () => void) => { onClose(); setTimeout(f, 250); };
  return (
    <Sheet open={open} onClose={onClose} title="Your message" testID="user-actions">
      {onEdit && t.text && !t.attachments?.length ? <SheetOption icon="create-outline" label="Edit" description="Later messages in this chat will be replaced." onPress={() => pick(() => onEdit(t))} testID="edit-message" /> : null}
      {onBranch ? <SheetOption icon="git-branch-outline" label="Branch from here" description="Start a new chat from this message" onPress={() => pick(() => onBranch(t))} testID="branch-message" /> : null}
      {t.text ? <SheetOption icon="copy-outline" label="Copy" onPress={() => { onClose(); void Clipboard.setStringAsync(t.text.replace(/^\[voice\]\s*/, "")); }} testID="copy-message" /> : null}
    </Sheet>
  );
}

function UserBubble({ t, onRetryQueued, onDiscardQueued, onEditQueued, onEditMessage, onBranch, from }: { t: Turn; onRetryQueued?: (id: string) => void; onDiscardQueued?: (id: string) => void; onEditQueued?: (id: string) => void; onEditMessage?: (t: Turn) => void; onBranch?: (t: Turn) => void; from?: DeviceLabel | null }) {
  const [menu, setMenu] = useState(false);
  // A live card press is sent as one compact line for the agent; here it shows as a small chip.
  const action = useMemo(() => (t.text.startsWith("[card ") ? parseUiAction(t.text) : null), [t.text]);
  // A Connect card's continuation line: "Connected Google".
  const joined = useMemo(() => (t.text.startsWith("[connection ") ? parseConnectLine(t.text) : null), [t.text]);
  if (action || joined) {
    return (
      <View>
        {action ? <ActionChip a={action} /> : <ConnectChip name={joined!.name} />}
        <Delivery t={t} onRetry={onRetryQueued} onDiscard={onDiscardQueued} onEdit={onEditQueued} />
      </View>
    );
  }
  const voice = t.text.startsWith("[voice]");
  const text = voice ? t.text.replace(/^\[voice\]\s*/, "") : t.text;
  const actions = !t.delivery && (onEditMessage || onBranch);
  return (
    <Animated.View entering={rise()} layout={motion(LinearTransition.duration(200))} style={styles.userWrap}>
      {t.attachments?.length ? (
        <View style={styles.userAtts}>
          {t.attachments.map((a) => <AttachmentThumb key={a.id} id={a.id} name={a.name} mime={a.mime} local={a.local} size={t.attachments!.length > 2 ? 64 : 92} />)}
        </View>
      ) : null}
      {text ? (
        actions ? (
          <Pressable style={styles.user} delayLongPress={350} onLongPress={() => { tap(); setMenu(true); }} testID="user-bubble"
            accessibilityHint={tr("Long-press to edit, branch or copy")} accessibilityActions={[{ name: "longpress" }]} onAccessibilityAction={() => setMenu(true)}>
            <Text style={styles.userText}>{text}</Text>
          </Pressable>
        ) : (
          <View style={styles.user}>
            <Text style={styles.userText} selectable>{text}</Text>
          </View>
        )
      ) : null}
      {actions ? <UserActions t={t} open={menu} onClose={() => setMenu(false)} onEdit={onEditMessage} onBranch={onBranch} /> : null}
      <Delivery t={t} onRetry={onRetryQueued} onDiscard={onDiscardQueued} onEdit={onEditQueued} />
      {from && !t.delivery ? (
        <View style={styles.voice} accessible accessibilityLabel={from.text} testID="device-mark">
          <Ionicons name={from.icon} size={11} color={colors.textFaint} />
          <Text style={styles.voiceText} numberOfLines={1}>{from.text}</Text>
        </View>
      ) : null}
      {voice ? <View style={styles.voice}><Ionicons name="mic" size={11} color={colors.textFaint} /><Text style={styles.voiceText}>Spoken</Text></View> : null}
    </Animated.View>
  );
}

export interface TurnHandlers {
  onAnswer?: (t: Turn, a: TurnApproval, c: ApprovalChoice) => void;
  onOpenBrowser?: (callId: string) => void;
  onRetry?: () => void;
  /** Continue a turn a restart cut off (the instance resumes it; nothing is re-sent). */
  onContinue?: () => void;
  /** The chat is full (context UX-2): open a new chat that starts with this one's summary and this turn's request. */
  onContinueNew?: (turnId: string) => void;
  /** "From <device>" under a user message (only in chats more than one device wrote in). */
  from?: DeviceLabel | null;
  /** Offline queue: Retry / Delete on a message that was not sent. */
  onRetryQueued?: (id: string) => void;
  onDiscardQueued?: (id: string) => void;
  onEditQueued?: (id: string) => void;
  /** Long-press on one of your sent messages: edit and send again from there / branch a new chat from it. */
  onEditMessage?: (t: Turn) => void;
  onBranch?: (t: Turn) => void;
}

/** `payments`: payment cards that belong at this turn's `request_payment` call (lib/payments placePayments). */
export const TurnView = memo(function TurnView({ t, onAnswer, payments, onOpenBrowser, onRetry, onContinue, onContinueNew, onRetryQueued, onDiscardQueued, onEditQueued, onEditMessage, onBranch, last, from }: TurnHandlers & { t: Turn; payments?: Payment[]; last?: boolean }) {
  if (t.role === "user") {
    // A message a compaction archived is no longer a live message on the instance: no edit, no branch.
    const bubble = <UserBubble t={t} onRetryQueued={onRetryQueued} onDiscardQueued={onDiscardQueued} onEditQueued={onEditQueued} onEditMessage={t.compacted ? undefined : onEditMessage} onBranch={t.compacted ? undefined : onBranch} from={from} />;
    // Vixi summarized the messages above (or this chat continues a full one): one quiet divider (context UX-1).
    return t.contextBefore ? <View><ContextDivider mark={t.contextBefore} />{bubble}</View> : bubble;
  }
  return <AssistantTurn t={t} onAnswer={onAnswer} payments={payments} onOpenBrowser={onOpenBrowser} onRetry={last ? onRetry : undefined} onContinue={last ? onContinue : undefined} onContinueNew={last ? onContinueNew : undefined} />;
});

const SUMMARIZING_AFTER_MS = 400;
/** The error row of a turn the instance closed (`t.notice`) or one that failed: its text and its one button. */
function errorRow(t: Turn): { text: string; action: "continue" | "retry" | "newChat" | null } {
  // The chat is full even after summarizing (UX-2): plain words and one tap into a new chat; Retry would fail the same way.
  if (t.errorCode === CONTEXT_FULL_CODE) return { text: tr(CONTEXT_COPY.full), action: "newChat" };
  // The person's own sign-out / quit / update stopped it: `t.error` says so, then Continue.
  if (t.stopCause && t.error) return { text: t.error, action: "continue" };
  switch (t.notice) {
    case "interrupted": return { text: nt("restarted"), action: "continue" };
    case "partial": return { text: nt("partial"), action: "retry" };
    case "automation": return { text: nt("automationStopped"), action: null };
    case "notRun": return { text: nt("wentWrong"), action: "retry" };
    default: return { text: t.error ?? nt("wentWrong"), action: "retry" };
  }
}

function AssistantTurn({ t, onAnswer, payments, onOpenBrowser, onRetry, onContinue, onContinueNew }: TurnHandlers & { t: Turn; payments?: Payment[] }) {
  const streaming = t.status === "streaming";
  const shownText = useSmoothText(t.text, streaming);
  // Helpers (delegate_task): the turn's swarm runs become compact Run cards; their delegate_task rows leave the tool list.
  const swarm = useSwarmState();
  const liveAsks = (t.approvals ?? []).map((a) => a.requestId).filter(Boolean).join("\n");
  useEffect(() => {
    noteLiveApprovals(t.id, liveAsks ? liveAsks.split("\n") : []);
    return () => noteLiveApprovals(t.id, []);
  }, [t.id, liveAsks]);
  const runs = useMemo(() => {
    const calls = t.steps.filter((c) => c.name === "delegate_task").map((c) => ({ id: c.id, callId: c.callId, startedAt: c.startedAt ?? t.startedAt ?? null, turn: t.id }));
    const all = Object.values(swarm.runs);
    if (!calls.length || !all.length) return [];
    const ids = new Set(assignRuns(calls, all).values());
    return all.filter((r) => ids.has(r.id));
  }, [swarm.runs, t.steps, t.startedAt, t.id]);
  const steps = useMemo(() => (runs.length ? t.steps.filter((c) => c.name !== "delegate_task") : t.steps), [runs.length, t.steps]);
  // S2: an answered command card folds into its finished "Ran a command" row as a quiet status ("Allowed once") instead of
  // sitting under the answer; waiting, expired and helper cards stay cards (chat/approvalFold.ts).
  const { folded, answered } = useFoldedApprovals(t);
  const parts = useMemo(() => turnParts({ text: shownText, steps }), [shownText, steps]);
  // Live cards render in place of their ui_show call, with the latest state across the whole chat.
  const { thread } = useLive();
  const plan = useMemo(() => settlePlan(planOf(t.steps), t.status), [t.steps, t.status]);
  const paid = useMemo(() => paymentAfterPart(parts, payments), [parts, payments]);
  // ONE live line while Vixi works: a running step shows itself (the step group's live row), so the status line only
  // speaks when no step is on screen ("Thinking…", "Writing…").
  const stepLive = streaming && steps.some((c) => c.status === "running");
  // A blocking compaction (UX-3): the turn is not stuck, Vixi is summarizing the earlier messages so it can go on.
  const summarizing = useHeld(streaming && !!t.compacting && !t.approvals?.some((a) => a.state === "pending"), SUMMARIZING_AFTER_MS);
  const status = summarizing ? tr(CONTEXT_COPY.summarizing) : streaming && !stepLive ? statusLine(t) ?? "Thinking…" : null;
  const worked = workedMs(t);
  // A turn that streamed here crossfades its status in place ("Thinking…" → "✓ Done"), so nothing below it moves.
  const wasLive = useRef(streaming);
  const lastText = parts.reduce((n, p, i) => (p.kind === "text" ? i : n), -1);
  const pathname = usePathname();
  const canReport = t.status === "done" && !!t.text;
  const [menu, setMenu] = useState(false);
  const row = errorRow(t);
  return (
    <Animated.View entering={rise()} style={styles.asst} testID={streaming ? "assistant-streaming" : "assistant-turn"}>
      <Pressable accessible={false} delayLongPress={450} onLongPress={canReport ? () => { tap(); setMenu(true); } : undefined}>
      {status ? <View style={styles.statusSlot}><Shimmer text={status} testID={summarizing ? "summarizing" : "thinking"} /></View>
        : stepLive ? null
        : t.status !== "error" ? (
          <Animated.View entering={wasLive.current ? motion(FadeIn.duration(DURATION.base)) : undefined} style={styles.statusSlot} testID={t.status === "stopped" ? "turn-stopped" : "turn-done"}>
            {t.status === "stopped" ? <DoneLine label={stoppedLabel(t.stopReason)} tone="muted" />
              : t.resumed ? <DoneLine label={nt("restartedResumed")} tone="muted" />
              : <DoneLine label="Done" detail={worked && worked >= 1000 ? formatDuration(worked) : null} />}
          </Animated.View>
        ) : null}
      <PlanCard items={plan} live={streaming} />
      {t.thinking ? <ThinkingPanel text={t.thinking} live={t.thinkingLive === true && streaming} /> : null}
      {parts.map((p, i) => {
        const pay = paid.after.get(i)?.map((pay) => <PaymentCard key={pay.id} p={pay} />);
        if (p.kind === "text") return <Fragment key={p.key}><Markdown text={p.text} streaming={streaming && i === lastText} caret={streaming && i === parts.length - 1 && !t.steps.some((c) => c.status === "running")} testID="assistant-text" />{pay}</Fragment>;
        const settled = !streaming || i < parts.length - 1 || !!t.approvals?.length || !!payments?.length;
        const segs = splitCalls(p.calls, thread.byCall, thread.connect);
        if (segs.length === 1 && segs[0]!.kind === "tools") return <Fragment key={p.key}><ToolGroup calls={p.calls} onOpenBrowser={onOpenBrowser} live={streaming} settled={settled} answered={answered} />{/* A payment card sits right after the step that proposed it, not below the final text. */}{pay}</Fragment>;
        return (
          <Fragment key={p.key}>
            {segs.map((g, j) => g.kind === "card" ? <LiveCard key={g.key} card={g.card} />
              : g.kind === "connect" ? <ConnectCard key={g.key} callId={g.callId} />
              : <ToolGroup key={g.key} calls={g.calls} onOpenBrowser={onOpenBrowser} live={streaming} settled={settled || j < segs.length - 1} answered={answered} />)}
            {pay}
          </Fragment>
        );
      })}
      {runs.map((r) => <Fragment key={r.id}><RunCard run={r} /><RunQuestions run={r} /></Fragment>)}
      {t.approvals?.map((a, k) => (folded.has(k) ? null : <ApprovalCard key={`${a.runId}:${a.requestId}`} a={a} onAnswer={onAnswer ? (c) => onAnswer(t, a, c) : undefined} />))}
      {paid.trailing.map((p) => <PaymentCard key={p.id} p={p} />)}
      {t.status === "error" && row.action === "newChat" ? (
        // The full-chat card: its words take the whole width, the one action goes below them, aligned with the text.
        <View style={[styles.error, styles.errorStack]} testID="context-full">
          <View style={styles.errorHead}>
            <Ionicons name="alert-circle" size={18} color={colors.danger} accessibilityLabel="Error" style={{ marginTop: 1 }} />
            <Text style={styles.errorText} accessibilityLiveRegion="polite">{row.text}</Text>
          </View>
          {onContinueNew ? (
            <Pressable onPress={() => { tap(); onContinueNew(t.id); }} hitSlop={8} style={({ pressed }) => [styles.retry, styles.newChat, pressed && { opacity: 0.7 }]} testID="continue-new-chat" accessibilityRole="button" accessibilityLabel={tr(CONTEXT_COPY.continueNew)}>
              <Text style={styles.retryText} numberOfLines={2}>{tr(CONTEXT_COPY.continueNew)}</Text>
            </Pressable>
          ) : null}
        </View>
      ) : t.status === "error" ? (
        <View style={styles.error} testID="turn-error">
          <Ionicons name="alert-circle" size={18} color={colors.danger} accessibilityLabel="Error" />
          <Text style={styles.errorText} accessibilityLiveRegion="polite">{row.text}</Text>
          {row.action === "continue" && onContinue
            ? <Pressable onPress={() => { tap(); onContinue(); }} hitSlop={12} style={styles.retry} testID="turn-continue" accessibilityRole="button" accessibilityLabel={nt("continue")}><Text style={styles.retryText}>{nt("continue")}</Text></Pressable>
            : row.action === "retry" && onRetry ? <Pressable onPress={() => { tap(); onRetry(); }} hitSlop={12} style={styles.retry} testID="turn-retry" accessibilityRole="button" accessibilityLabel="Retry" accessibilityHint="Sends your last message again"><Text style={styles.retryText}>Retry</Text></Pressable> : null}
        </View>
      ) : null}
      {/* Files this turn changed, with Undo/Redo (docs/CODING.md). */}
      {!streaming ? <ChangesCard turnId={t.id} /> : null}
      {/* The action row comes once the answer is fully shown: the reveal can still be typing the last line when the turn
          ends, and a row placed before that line overlapped it (Android tablet, phase1-r2). */}
      {t.status === "done" && t.text && shownText.length >= t.text.length ? <Footer text={t.text} onRetry={onRetry} onMore={() => setMenu(true)} /> : null}
      </Pressable>
      {canReport ? (
        <Menu open={menu} onClose={() => setMenu(false)} title="Vixi's answer" testID="answer-actions" actions={[
          { id: "copy", icon: "copy-outline", label: "Copy", onPress: () => void Clipboard.setStringAsync(t.text) },
          ...(onRetry ? [{ id: "retry", icon: "refresh" as const, label: "Try again", hint: "Sends your last message again", onPress: onRetry }] : []),
          { id: "report", icon: "flag-outline", label: "Report this answer", danger: true, onPress: () => askReport(t.id, pathname) },
        ]} />
      ) : null}
    </Animated.View>
  );
}

/** Report an answer: confirm, then open the "Report this answer" sheet (message id only). */
function askReport(messageId: string, pathname: string) {
  Alert.alert("Report this answer?", "Tell Vixi AI this answer was wrong, unsafe or offensive. We send which answer it was, not what it said.", [
    { text: "Cancel", style: "cancel" },
    { text: "Report this answer", style: "destructive", onPress: () => openAnswerReport(messageId, pathname) },
  ]);
}

/** The quiet row under an answer: copy (a check draws for a moment), try again, more. Long-press on the answer opens the same menu. */
function Footer({ text, onRetry, onMore }: { text: string; onRetry?: () => void; onMore?: () => void }) {
  const [copied, setCopied] = useState(false);
  // A plain opacity fade, not a layout `entering` animation: on Android those hold the view's frame until they end, so a
  // line laid out above it in the meantime was drawn under the row.
  const fade = useSharedValue(REDUCED_MOTION ? 1 : 0);
  useEffect(() => { if (!REDUCED_MOTION) fade.value = withTiming(1, { duration: DURATION.base }); }, [fade]);
  const fadeStyle = useAnimatedStyle(() => ({ opacity: fade.value }));
  return (
    <Animated.View style={[styles.footer, fadeStyle]} testID="turn-footer">
      {text ? (
        <Pressable onPress={() => { tap(); void Clipboard.setStringAsync(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1400); }); }} hitSlop={6} style={({ pressed }) => [styles.footBtn, pressed && styles.footBtnDown]} accessibilityRole="button" accessibilityLabel={copied ? "Copied" : "Copy answer"} testID="turn-copy">
          {copied ? <CheckMark size={16} color={colors.textDim} /> : <Ionicons name="copy-outline" size={16} color={colors.textFaint} />}
        </Pressable>
      ) : null}
      {onRetry ? (
        <Pressable onPress={() => { tap(); onRetry(); }} hitSlop={6} style={({ pressed }) => [styles.footBtn, pressed && styles.footBtnDown]} accessibilityRole="button" accessibilityLabel="Retry" testID="turn-again">
          <Ionicons name="refresh" size={16} color={colors.textFaint} />
        </Pressable>
      ) : null}
      {onMore ? (
        <Pressable onPress={() => { tap(); onMore(); }} hitSlop={6} style={({ pressed }) => [styles.footBtn, pressed && styles.footBtnDown]} accessibilityRole="button" accessibilityLabel="More" testID="turn-more">
          <Ionicons name="ellipsis-horizontal" size={16} color={colors.textFaint} />
        </Pressable>
      ) : null}
    </Animated.View>
  );
}

/* ---------------- thread ---------------- */

export interface ThreadHandle { toEnd: (animated?: boolean) => void }

/** The approval cards still waiting for an answer, as one key ("run:req,..."). */
export function waitingCards(turns: Pick<Turn, "approvals">[]): string {
  return turns.flatMap((t) => (t.approvals ?? []).filter((a) => a.state === "pending").map((a) => `${a.runId}:${a.requestId}`)).join(",");
}

/**
 * The transcript list. While new content arrives it follows the bottom only if you were at the bottom; scrolling up
 * releases it and shows "Jump to latest"; coming back re-sticks.
 */
export const Thread = forwardRef<ThreadHandle, {
  turns: Turn[]; render: (t: Turn, i: number) => ReactElement; footer?: ReactElement; empty?: ReactElement; testID?: string; bottomInset?: number;
  /** This chat's session (provided to the cards in it as ChatSessionContext); omit for a list that is not a chat. */
  sessionId?: string | null;
  /** Makes the chat about a study set (a set card's "Turn into" chips). */
  onStudySet?: (setId: string) => void;
}>(function Thread({ turns, render, footer, empty, testID, bottomInset = 0, sessionId, onStudySet }, ref) {
  const session = useMemo(() => (sessionId === undefined ? undefined : { sessionId, aboutSet: onStudySet }), [sessionId, onStudySet]);
  const list = useRef<FlatList<Turn>>(null);
  const atBottom = useRef(true);
  const [away, setAway] = useState(false);
  const toEnd = useCallback((animated = true) => { atBottom.current = true; setAway(false); list.current?.scrollToEnd({ animated }); }, []);
  // Stick to the bottom when the content grows or the list shrinks (a card, "Summarizing…" or a bar above the composer
  // appears). Again on the next frame: the first scrollToEnd can use the old size and leave the newest row cut off
  // under the bar or the composer (iOS QA, context UX-2/3).
  const stick = useCallback(() => {
    if (!atBottom.current) return;
    list.current?.scrollToEnd({ animated: false });
    requestAnimationFrame(() => { if (atBottom.current) list.current?.scrollToEnd({ animated: false }); });
  }, []);
  const onLayout = stick;
  useImperativeHandle(ref, () => ({ toEnd }), [toEnd]);
  // Sending a message always brings you to it.
  const lastUser = [...turns].reverse().find((t) => t.role === "user")?.id;
  const seenUser = useRef(lastUser);
  useEffect(() => {
    if (lastUser && lastUser !== seenUser.current) toEnd(true);
    seenUser.current = lastUser;
  }, [lastUser, toEnd]);
  // A new card waiting for you (an approval) always scrolls fully into view above the composer (iOS QA r2: cards sat
  // below the fold while their timer ran). After its enter animation has laid it out.
  const waitingKey = waitingCards(turns);
  const seenWaiting = useRef(waitingKey);
  useEffect(() => {
    const fresh = waitingKey && waitingKey.split(",").some((k) => !seenWaiting.current.split(",").includes(k));
    seenWaiting.current = waitingKey;
    if (!fresh) return;
    const h = setTimeout(() => toEnd(true), 350);
    return () => clearTimeout(h);
  }, [waitingKey, toEnd]);
  const lastY = useRef(0);
  // Only the user dragging up releases the stick (content growing, the keyboard closing or our own scrollToEnd never
  // do); reaching the bottom again re-sticks.
  const dragging = useRef(false);
  const onScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
    const y = contentOffset.y;
    const gap = contentSize.height - (y + layoutMeasurement.height);
    if (gap < 48) atBottom.current = true;
    else if (dragging.current && y < lastY.current - 2) atBottom.current = false;
    lastY.current = y;
    const away = !atBottom.current;
    setAway((a) => (a === away ? a : away));
  }, []);
  const keyExtractor = useCallback((t: Turn) => t.id, []);
  const renderItem = useCallback(({ item, index }: { item: Turn; index: number }) => render(item, index), [render]);
  return (
    <ChatSessionContext.Provider value={session}>
    <View style={{ flex: 1 }}>
      <FlatList
        ref={list}
        data={turns}
        keyExtractor={keyExtractor}
        renderItem={renderItem}
        ListFooterComponent={footer}
        contentContainerStyle={{ paddingHorizontal: space(4), paddingTop: space(3), paddingBottom: space(4) + bottomInset, flexGrow: 1 }}
        onScroll={onScroll}
        onScrollBeginDrag={() => { dragging.current = true; }}
        onScrollEndDrag={() => { dragging.current = false; }}
        onLayout={onLayout}
        scrollEventThrottle={32}
        onContentSizeChange={stick}
        keyboardDismissMode="interactive"
        keyboardShouldPersistTaps="handled"
        ListEmptyComponent={empty}
        maintainVisibleContentPosition={undefined}
        removeClippedSubviews={false}
        initialNumToRender={12}
        windowSize={9}
        maxToRenderPerBatch={8}
        testID={testID}
      />
      {away && turns.length ? (
        <Animated.View entering={motion(FadeIn.duration(DURATION.base))} exiting={motion(FadeOut.duration(DURATION.fast))} style={[styles.jumpWrap, { bottom: space(3) + bottomInset }]} pointerEvents="box-none">
          <Press onPress={() => toEnd(true)} scale={0.92} style={styles.jump} accessibilityLabel="Jump to latest" testID="jump-latest" hitSlop={6}>
            <Ionicons name="arrow-down" size={18} color={colors.text} />
          </Press>
        </Animated.View>
      ) : null}
    </View>
    </ChatSessionContext.Provider>
  );
});

const styles = themed(() => StyleSheet.create({
  delivery: { flexDirection: "row", alignItems: "center", gap: space(2), marginTop: space(1), alignSelf: "flex-end", minHeight: 20 },
  deliveryText: { fontSize: size.caption, color: colors.textFaint, fontFamily: font.text },
  deliveryLink: { fontSize: size.caption, fontWeight: weight.semibold, color: colors.accent, fontFamily: font.text },
  userWrap: { alignItems: "flex-end", marginTop: space(4), marginBottom: space(2), gap: 6 },
  userAtts: { flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 6, maxWidth: "86%" },
  user: { backgroundColor: colors.bubble, borderRadius: radius.bubble, borderBottomRightRadius: radius.tail, paddingHorizontal: space(4), paddingVertical: 10, maxWidth: "86%" },
  userText: { color: colors.bubbleFg, fontSize: size.input, lineHeight: 22, fontFamily: font.text },
  voice: { flexDirection: "row", alignItems: "center", gap: space(1), paddingRight: space(1) },
  voiceText: { fontSize: size.caption, color: colors.textFaint, fontFamily: font.text },
  statusSlot: { marginBottom: space(2), minHeight: 20, justifyContent: "center" },
  asst: { marginTop: space(2), marginBottom: space(2) },
  meta: { fontSize: size.label, color: colors.textDim, marginTop: 2, fontFamily: font.text },
  error: { flexDirection: "row", alignItems: "center", gap: space(2), marginTop: space(2), paddingVertical: space(2), paddingLeft: space(3), paddingRight: space(2), minHeight: 48, borderRadius: radius.field, backgroundColor: colors.dangerSoft },
  errorText: { flex: 1, fontSize: size.ui, lineHeight: 20, color: colors.text, fontFamily: font.text },
  errorStack: { flexDirection: "column", alignItems: "stretch", paddingVertical: space(3), paddingRight: space(3) },
  errorHead: { flexDirection: "row", alignItems: "flex-start", gap: space(2) },
  newChat: { alignSelf: "flex-start", marginLeft: 18 + space(2), height: undefined, minHeight: 32, paddingVertical: 6 },
  retry: { paddingHorizontal: 12, height: 32, borderRadius: radius.full, backgroundColor: colors.surface, justifyContent: "center" },
  retryText: { fontSize: size.label, fontWeight: weight.semibold, color: colors.text, fontFamily: font.text },
  footer: { flexDirection: "row", alignItems: "center", gap: 2, marginTop: space(1), marginLeft: -8 },
  footBtn: { width: 32, height: 32, alignItems: "center", justifyContent: "center", borderRadius: radius.full },
  footBtnDown: { backgroundColor: colors.hover },
  jumpWrap: { position: "absolute", left: 0, right: 0, alignItems: "center" },
  jump: { width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center", backgroundColor: colors.float, ...(depth.e2 as object) },
}));
