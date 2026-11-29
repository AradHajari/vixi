"use client";
// A helper's own chat (docs/handoffs/subagent-tree/ui.md §7.4): the same thread as the main chat (UserMessage,
// AssistantTurn with tool rows, results and live streaming), opened from a tree row. On top a header strip: where it
// sits in the tree (crumbs; a back chevron with its parent on phones), its status, device, tier, cost and Stop. The
// thread starts with the task its parent gave it (a quiet note, never the person's bubble), then its turns, the
// person's own messages to it ("To this helper"), its own helpers, what it waits for, its result and its own asks.
// The composer under it is the page's (it talks to this helper while this chat is open).
import { Fragment, memo, useContext, useLayoutEffect, useMemo, useRef, useState } from "react";
import { memberChatBody, turnsPending } from "./member-open";
import {
  compactTokens, formatDuration, isMemberActive, parseMemberKey, swarmMs, treePath, usd,
  type MemberKey, type SwarmTranscriptReply, type TreeNode, type TreeStatus, type UiSwarmMember,
} from "@hermes/client";
import { useT } from "../../../i18n/provider";
import { tf } from "../../../../lib/i18n/fallback";
import { useApp } from "../../app-root";
import { cx, Empty, ErrorBox, Skeleton, Spinner } from "../../../ui";
import { Markdown } from "../../markdown";
import { AssistantTurn, UserMessage } from "../message";
import { JumpPill, useStickToBottom } from "../scroll";
import { StatusMark, UiGlyph } from "../tool-icons";
import { useCrossfade, useHeightTween } from "../live/motion";
import { contractReply, deviceName, deviceOs } from "../../../../lib/swarm-ui";
import { useSwarm } from "../swarm/context";
import { isTerminalCall } from "../tools";
import { DefaultDeviceCtx } from "../../workspace/context";
import { DeviceChip, HelpersGlyph, TierChip } from "../swarm/device-chip";
import { TeamCrumbs } from "./crumbs";
import { HeldForOkCtx } from "../terminal-card";
import { HelperAsks, HelperQuestions, HelperResult, SubHelpers } from "./member-slots";
import { useMemberTranscript, type MemberMessage } from "./use-member-transcript";
import "../composer.css";
import "./member.css";

const noop = () => undefined;
const ACTIVE: ReadonlySet<TreeStatus> = new Set<TreeStatus>(["queued", "running", "waiting"]);
const sameWords = (a: string, b: string) => a.replace(/\s+/g, " ").trim() === b.replace(/\s+/g, " ").trim();

export interface MemberChatProps {
  memberKey: MemberKey;
  /**
   * A finished helper can't take messages any more: "Send to Vixi instead" hands `text` (the helper's final answer) to
   * the main chat. The page goes back to Vixi and prefills its composer. Absent: not offered.
   */
  onSendToMain?: (text: string) => void;
  /** The phone header's back chevron and the unavailable state's button (default: focus.up / focus.close). */
  onBack?: () => void;
  /** Overrides the transcript read (fixtures, the screenshot harness). */
  load?: (after: string | null) => Promise<SwarmTranscriptReply>;
  /**
   * A still copy under the edge swipe of a deeper helper's chat (member-layer.tsx): the same thread from the cache and
   * the store, but no live watch of its own and no asks (they count only where the person can answer them).
   */
  still?: boolean;
}

type DeviceDefault = { name: string; os: string; all?: { name: string; os: string }[] };
const onDeviceCache = new WeakMap<MemberMessage, { name: string; out: MemberMessage }>();
/**
 * A helper placed on a computer runs its commands there: its terminal calls without a `node` arg name that computer
 * (the cards would otherwise say "Vixi cloud"). Same objects from render to render (memoised turns don't re-render).
 */
function onDevice(msgs: MemberMessage[], name: string | null): MemberMessage[] {
  if (!name) return msgs;
  return msgs.map((m) => {
    if (m.role !== "assistant" || !m.tools.some((c) => !c.args?.node && isTerminalCall(c))) return m;
    const hit = onDeviceCache.get(m);
    if (hit && hit.name === name) return hit.out;
    const out = { ...m, tools: m.tools.map((c) => (!c.args?.node && isTerminalCall(c) ? { ...c, args: { ...c.args, node: name } } : c)) };
    onDeviceCache.set(m, { name, out });
    return out;
  });
}

/** delegate_task rows of a helper that has its own helpers: the inline tree takes their place, after that turn. */
function placeSubHelpers(msgs: MemberMessage[], has: boolean): { messages: MemberMessage[]; after: string | null } {
  if (!has) return { messages: msgs, after: null };
  let after: string | null = null;
  const out = msgs.map((m) => {
    if (m.role !== "assistant" || !m.tools.some((t) => t.name === "delegate_task")) return m;
    after ??= m.id;
    return { ...m, tools: m.tools.filter((t) => t.name !== "delegate_task") };
  });
  return { messages: out, after };
}

const NO_WATCH = () => noop;

export const MemberChat = memo(function MemberChat({ memberKey, onSendToMain, onBack, load, still = false }: MemberChatProps) {
  const t = useT("app.chat.swarm");
  const { client } = useApp();
  const { state, tree, focus, actions, nodes } = useSwarm();
  const k = parseMemberKey(memberKey);
  const run = k ? state.runs[k.runId] : undefined;
  const member = run && k ? run.members[k.memberId] : undefined;
  const node: TreeNode | undefined = tree.nodes[memberKey];
  const path = useMemo(() => (node ? treePath(tree, memberKey) : []), [tree, memberKey, node]);
  const parent = path.length > 1 ? path[path.length - 2]! : tree.root;
  // Null while neither the tree nor the run knows it (a link to a helper that is gone, a run still loading): no badge,
  // no Stop, nothing live; never a guessed "Working".
  const status: TreeStatus | null = node?.status ?? (member ? (member.status as TreeStatus) : null);
  // Gone (a bad key, or a loaded run without it) is known before the read; a 404 from the read makes it gone too.
  // A gone helper is never active: no Stop, no live watch, no poll.
  const missing = !k || (!!run?.loaded && !member && !node);
  const working = !missing && (member ? isMemberActive(member.status) : !!status && ACTIVE.has(status));
  const tx = useMemberTranscript({ client, runId: k?.runId ?? null, memberId: k?.memberId ?? null, active: working, load, watch: still ? NO_WATCH : undefined });
  const gone = missing || tx.state === "unavailable";
  const active = working && !gone;
  const name = node?.name || t("transcriptTitle");
  const back = onBack ?? focus.up;

  const { scrollRef, contentRef, away, scrollToBottom } = useStickToBottom(active);
  const [scrolled, setScrolled] = useState(false);
  // Opens at the newest message, once per helper, as soon as its chat is there.
  const landed = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (tx.state !== "ready" || landed.current === memberKey) return;
    landed.current = memberKey;
    scrollToBottom({ instant: true });
  }, [tx.state, memberKey, scrollToBottom]);

  const hasSubs = !!node?.children.length;
  // Its computer (null = Vixi's cloud): the default device of its steps and terminal cards.
  const where = member?.node ?? node?.node ?? null;
  const devName = where ? deviceName(where, nodes) : null;
  const devOs = where ? deviceOs(where, nodes) : null;
  const outer = useContext(DefaultDeviceCtx);
  const device = useMemo<DeviceDefault | null>(() => (devName && devOs
    ? { name: devName, os: devOs, all: [{ name: devName, os: devOs }, ...(outer?.all ?? []).filter((d) => d.name !== devName)] }
    : outer), [devName, devOs, outer]);
  const placed = useMemo(() => placeSubHelpers(onDevice(tx.messages, devName), hasSubs), [tx.messages, devName, hasSubs]);
  const subs = hasSubs ? <li className="mc-subs-li" key="subs"><SubHelpers tree={tree} current={memberKey} rootKey={memberKey} onOpen={focus.open} /></li> : null;
  // Its parent's words: the goal it was given, else the first message (cleaned of the run's context pack).
  // A coding agent's member goal is a short row label ("claude-code: why"); the brief it was sent is the transcript's first row.
  const coder = !!k && k.memberId.startsWith("coder:");
  const task = (coder && tx.taskText) || member?.goal?.trim() || tx.taskText || node?.goal || "";
  const finished = !active && !!member && member.status !== "queued";
  const waiting = active && (status === "waiting" || status === "queued" || !!node?.waitingOn);
  // The final answer is usually the last turn already: the summary shows only when it adds something.
  const lastTurn = [...tx.messages].reverse().find((m) => m.role === "assistant");
  const lastText = lastTurn?.content ?? "";
  const lastTurnId = lastTurn?.id ?? null;
  // Its running command waits for the person's OK: that card says so instead of "Running".
  const needsOk = active && !!node?.needs.some((n) => n.kind === "approval");
  const said = member?.summary ? contractReply(member.summary) : "";
  // S12 F4: while its transcript loads, the chat opens at once from what the tree already knows (the task, its own
  // helpers, its asks and questions, what it waits for); only the turns show a short placeholder.
  const loading = turnsPending({ txState: tx.state });
  const body = memberChatBody({ gone, txState: tx.state, task, hasNode: !!node });
  const summary = finished && said && !lastText.includes(said.trim().slice(0, 120)) && !sameWords(said, lastText) ? said : null;

  return (
    <div className="mc-chat ct" data-testid="member-chat" data-status={status ?? undefined}>
      <h2 className="sr-only" tabIndex={-1} data-layer-focus>{name}</h2>
      <Head
        node={node} name={name} parent={parent} path={path} status={status} active={active} scrolled={scrolled} gone={gone}
        onBack={back} onOpen={focus.open} costUsd={member?.costUsd ?? 0} tokens={(member?.inputTokens ?? 0) + (member?.outputTokens ?? 0)}
        onStop={k && actions ? () => actions.stopMember(k.runId, k.memberId) : null}
      />
      <div
        ref={scrollRef} className="mc-scroller ct-scroller" role="region" aria-label={name} tabIndex={0} data-testid="member-messages"
        onScroll={(e) => { const s = e.currentTarget.scrollTop > 2; if (s !== scrolled) setScrolled(s); }}
      >
        <div ref={contentRef} className="mx-auto w-full max-w-[calc(var(--col)+2*var(--gutter))] px-[var(--gutter)] pt-4 pb-10 max-sm:px-4">
          {body === "gone" ? (
            <div className="pt-[8vh]">
              <Empty icon={<HelpersGlyph className="size-5" />} title={t("team.unavailable")}
                action={<button type="button" className="btn btn-secondary" onClick={focus.close} data-testid="member-back-to-vixi">{t("team.backToVixi")}</button>} />
            </div>
          ) : body === "error" ? (
            <div className="mx-auto max-w-md pt-[8vh]"><ErrorBox onRetry={tx.retry}>{t("transcriptError")}</ErrorBox></div>
          ) : body === "skeleton" ? (
            <ThreadSkeleton task={task} parent={parent.name} />
          ) : (
            <DefaultDeviceCtx.Provider value={device}>
            <ol className="ct-thread" aria-live="polite" aria-busy={active || loading} aria-label={name}>
              {task && <TaskNote text={task} from={parent.name} />}
              {loading && <TurnsPending />}
              {!loading && placed.messages.map((m) => m.toHelper ? <SteerBubble key={m.id} m={m} restarts={!!k?.memberId?.startsWith("coder:")} />
                : m.role === "user" ? <UserMessage key={m.id} m={m} />
                : (
                  <Fragment key={m.id}>
                    <HeldForOkCtx.Provider value={m.id === lastTurnId && needsOk ? t("team.waitingOn.approval") : null}>
                      <AssistantTurn m={m} onAnswer={noop} onRetry={noop} canRetry={false} />
                    </HeldForOkCtx.Provider>
                    {placed.after === m.id && subs}
                  </Fragment>
                ))}
              {placed.after === null && subs}
              {/* an ask that waits is its own card: no second "Waiting for your OK" line */}
              {waiting && status && !node?.needs.length && <WaitLine node={node} status={status} />}
              {!loading && !active && !tx.messages.length && !task && <li className="sw-empty" data-testid="member-empty">{t("transcriptEmpty")}</li>}
              {!loading && finished && member && <EndLine member={member} status={status ?? (member.status as TreeStatus)} summary={summary} turns={tx.messages.filter((m) => m.role === "assistant").length} />}
              {!still && <HelperQuestions memberKey={memberKey} />}
              {!still && <HelperAsks memberKey={memberKey} client={client} />}
            </ol>
            </DefaultDeviceCtx.Provider>
          )}
        </div>
      </div>
      {!still && <JumpPill show={away && !gone} live={active} onClick={() => scrollToBottom({ smooth: true })} />}
    </div>
  );
});


/* ---------------- header strip ---------------- */

const BADGE: Partial<Record<TreeStatus, string>> = { running: "badge-accent", waiting: "badge-warn", done: "badge-success", failed: "badge-danger" };

function Head({ node, name, parent, path, status, active, scrolled, gone, onBack, onOpen, costUsd, tokens, onStop }: {
  node: TreeNode | undefined; name: string; parent: TreeNode; path: TreeNode[]; status: TreeStatus | null; active: boolean; scrolled: boolean; gone: boolean;
  onBack: () => void; onOpen: (key: MemberKey, el?: Element | null) => void; costUsd: number; tokens: number; onStop: (() => Promise<boolean>) | null;
}) {
  const t = useT("app.chat.swarm");
  const { nodes: computers } = useSwarm();
  // A helper that waits for the person's answer or OK says "Needs you", as its row in the tree does (never a bare "Waiting").
  const needs = active && !!node?.needs.length;
  const shown = needs ? "waiting" : status === "idle" ? "running" : status;
  const label = needs ? t("team.needsYou") : shown ? t(`status.${shown}`) : "";
  const badge = useRef<HTMLSpanElement>(null);
  useCrossfade(badge, needs ? "needs" : shown ?? "");
  const [stopping, setStopping] = useState(false);
  useLayoutEffect(() => { if (!active) setStopping(false); }, [active]);
  const stop = async () => {
    if (!onStop || stopping) return;
    setStopping(true);
    if (!(await onStop())) setStopping(false);
  };
  const backLabel = parent.kind === "root" ? t("team.backToVixi") : t("team.back", { name: parent.name });
  return (
    <header className="mc-head vx-edge" data-scrolled={scrolled ? "true" : undefined} data-testid="member-head">
      <button type="button" className="icon-btn icon-btn-lg mc-back" onClick={onBack} aria-label={backLabel} title={backLabel} data-testid="member-back">
        <UiGlyph name="chevron" className="mc-back-chev" strokeWidth={2} />
      </button>
      <div className="mc-head-main">
        {/* A helper the tree doesn't know (gone, an old link) still sits under Vixi: "Vixi › Helper's chat", Vixi one click back. */}
        <TeamCrumbs path={path.length > 0 ? path : [parent]} here={path.length > 0 ? undefined : name} onOpen={onOpen} className="mc-head-crumbs" />
        <div className="mc-head-names" aria-hidden>
          <p className="mc-head-name"><bdi dir="auto" className="mc-trunc">{name}</bdi></p>
          <p className="mc-head-parent"><bdi dir="auto" className="mc-trunc">{parent.name}</bdi></p>
        </div>
      </div>
      {!gone && <div className="mc-head-side">
        {shown && (
          <span ref={badge} className={cx("badge mc-badge", BADGE[shown])} data-testid="member-status" data-needs={needs || undefined} role="status" aria-label={label}>
            {shown === "running" && <StatusMark status="running" className="size-3" />}
            {shown === "waiting" && <span className="dot" aria-hidden />}
            <span className="mc-badge-text">{label}</span>
          </span>
        )}
        {node && node.kind !== "root" && (computers?.length ?? 0) > 1 && <span className="mc-head-device"><DeviceChip node={node.node} /></span>}
        {/* The model chip only when it differs from Vixi's own (the default tier). */}
        {node && node.tier !== "smart" && <span className="mc-head-tier"><TierChip tier={node.tier} /></span>}
        {(costUsd > 0 || tokens > 0) && (
          <span className="sw-cost tabular-nums mc-head-cost" title={t("tokens", { tokens: compactTokens(tokens) })}>{costUsd > 0 ? usd(costUsd) : compactTokens(tokens)}</span>
        )}
        {active && onStop && (
          // The composer's Stop (composer.css .cmp-send): the same filled circle with the square, a 44 px target.
          <button
            type="button" className="cmp-send mc-stop" data-mode="stop" data-ready="true" onClick={stop} disabled={stopping}
            aria-label={t("stopHelper", { goal: name })} title={t("team.stopTitle")} data-testid="member-stop"
          >
            {stopping ? <Spinner className="size-3.5" /> : <span className="cmp-send-stop" aria-hidden />}
          </button>
        )}
      </div>}
    </header>
  );
}

/* ---------------- thread parts ---------------- */

/** What its parent asked it to do: a quiet note at the top, folded after 4 lines. Never the person's bubble. */
function TaskNote({ text, from }: { text: string; from: string }) {
  const t = useT("app.chat.swarm");
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  const box = useRef<HTMLLIElement>(null);
  const body = useRef<HTMLParagraphElement>(null);
  useHeightTween(box, open);
  useLayoutEffect(() => {
    const el = body.current;
    if (!el) return;
    const check = () => { if (!open) setLong(el.scrollHeight - el.clientHeight > 2); };
    check();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, [text, open]);
  return (
    <li ref={box} className="mc-task vx-rise" data-testid="task-note" data-open={open || undefined}>
      <p className="mc-task-from"><HelpersGlyph className="size-3.5 shrink-0" /><span className="truncate">{t("team.taskFrom", { name: from })}</span></p>
      <p ref={body} className="mc-task-text">{text}</p>
      {(long || open) && (
        <button type="button" className="mc-task-more" aria-expanded={open} onClick={() => setOpen(!open)} data-testid="task-more">
          {open ? t("team.showLess") : tf(t, "team.taskMore", "Show all")}
        </button>
      )}
    </li>
  );
}

/** The person's own message to this helper: their ink bubble with a small "To this helper" mark under it. */
function SteerBubble({ m, restarts = false }: { m: MemberMessage; restarts?: boolean }) {
  const t = useT("app.chat.swarm");
  const mark = useRef<HTMLSpanElement>(null);
  useCrossfade(mark, m.toHelper ?? "");
  // A coding agent takes a steer by stopping and starting again with the message: say so, it is not "next step".
  const text = m.toHelper === "pending" ? `${t("team.toThisHelper")} · ${restarts ? t("team.deliveredRestart") : t("team.deliveredLater")}` : t("team.toThisHelper");
  return (
    <li className="ct-user vx-rise" data-role="user" data-testid="steer-bubble" data-state={m.toHelper}>
      <div className="ct-user-row"><div className="ct-bubble" data-testid="user-text">{m.content}</div></div>
      <span ref={mark} className="mc-steer-mark" title={text}>
        <HelpersGlyph className="size-3 shrink-0" />
        <span className="truncate">{text}</span>
      </span>
    </li>
  );
}

function waitText(t: ReturnType<typeof useT>, node: TreeNode | undefined, status: TreeStatus): string {
  // An OK it needs reads "Waiting for your OK"; a question "Waiting for your answer".
  if (node?.needs.some((n) => n.kind === "approval")) return t("team.waitingOn.approval");
  if (node?.needs.length) return t("team.waitingOn.answer");
  const w = node?.waitingOn;
  if (w) {
    if (w.kind === "time") {
      const at = swarmMs(w.until ?? null);
      return t("team.waitingOn.time", { time: at ? new Date(at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }) : "…" });
    }
    if (t.has(`team.waitingOn.${w.kind}`)) return t(`team.waitingOn.${w.kind}`);
  }
  return t(status === "queued" ? "status.queued" : "status.waiting");
}

/** What a waiting helper waits for (an answer, an OK, its helpers, mail, a free spot, a time), where its live line would be. */
function WaitLine({ node, status }: { node: TreeNode | undefined; status: TreeStatus }) {
  const t = useT("app.chat.swarm");
  const text = waitText(t, node, status);
  const line = useRef<HTMLSpanElement>(null);
  useCrossfade(line, text);
  return (
    <li className="mc-wait vx-fade" data-testid="member-wait">
      <p className="ct-line">
        <span className="ct-line-lead"><span className="sw-dot" data-s={status === "queued" ? "queued" : "waiting"} aria-hidden /></span>
        <span ref={line} className="ct-line-text">{text}</span>
      </p>
    </li>
  );
}

/** How it ended (done / didn't finish / stopped), how long it took and what it cost, then its findings. */
function EndLine({ member, status, summary }: { member: UiSwarmMember; status: TreeStatus; summary: string | null; turns?: number }) {
  // How it ended and what it cost are in the header (state and cost once); only what it found is said here.
  if (!summary && !hasResult(member.result)) return null;
  return (
    <li className="mc-end vx-rise" data-testid="member-end" data-status={status}>
      <div className="mc-end-body card">
        {summary && <div className="ct-text"><Markdown text={summary} /></div>}
        <HelperResult m={member} />
      </div>
    </li>
  );
}

const hasResult = (r: unknown): boolean => {
  const o = r && typeof r === "object" ? (r as Record<string, unknown>) : null;
  return !!o && ["findings", "artifacts", "next_steps"].some((k) => Array.isArray(o[k]) && (o[k] as unknown[]).length > 0);
};

/** Its turns while the transcript loads (the rest of the chat is already there): two quiet lines. */
function TurnsPending() {
  const t = useT("app.chat.swarm");
  return (
    <li className="vx-fade space-y-2" aria-label={t("transcriptTitle")} data-testid="member-loading">
      <Skeleton className="h-4 w-4/5" /><Skeleton className="h-4 w-3/5" />
    </li>
  );
}

/** Loading, nothing known yet (a cold link): shaped like the chat it becomes (the task note, a few lines of text, a step line). */
function ThreadSkeleton({ task, parent }: { task: string; parent: string }) {
  const t = useT("app.chat.swarm");
  return (
    <div className="vx-fade space-y-6" aria-busy aria-label={t("transcriptTitle")} data-testid="member-loading">
      {task ? (
        <div className="mc-task" aria-hidden>
          <p className="mc-task-from"><HelpersGlyph className="size-3.5 shrink-0" /><span className="truncate">{t("team.taskFrom", { name: parent })}</span></p>
          <p className="mc-task-text">{task}</p>
        </div>
      ) : <Skeleton className="h-16 w-full rounded-[var(--r-lg)]" />}
      <div className="space-y-2"><Skeleton className="h-4 w-11/12" /><Skeleton className="h-4 w-4/5" /><Skeleton className="h-4 w-3/5" /></div>
      <div className="flex items-center gap-2"><Skeleton className="size-4 rounded-full" /><Skeleton className="h-4 w-2/5" /></div>
    </div>
  );
}
