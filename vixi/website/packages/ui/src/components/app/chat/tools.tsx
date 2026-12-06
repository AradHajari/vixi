"use client";
// Tool activity in the thread, one pattern: while Vixi works, a live line (spinner + the current step in sheen text) with
// the steps listed under it as quiet rows; once the turn has moved on, the rows fold into one summary line
// ("Searched the web and read a page · 3s") that opens in place. Each row opens its detail (tool-details.tsx).
import { installSharedClock } from "../../../lib/shared-clock";
import { lazyPart } from "../../lazy-part";
import { delegationOfCard, type DelegationCardJson } from "../code/factory";
import { memo, useContext, useEffect, useId, useMemo, useRef, useState } from "react";
import { browserAction, browserFrames, formatDuration, terminalOutput, type ToolCall } from "@hermes/client";
import { FILE_ID_RE } from "@hermes/protocol";
import { describeToolText as describeTool } from "../../../lib/tool-text";
import { hostname, callCopyText, callLabel, groupDuration, isQuietCommand, plainFailure, runningCall, summarizeKinds } from "../../../lib/chat-ui";
import { useT } from "../../i18n/provider";
import { cx, Skeleton, Spinner } from "../../ui";
import { useFullCall } from "./full-output";
import { useAppOptional } from "../app-root";
import { useFileUrl } from "../files-ui";
import { shotSrc } from "../../../lib/image-src";
import { useFileMeta } from "../files-ui";
import { useWorkspace } from "../workspace";
import { PublicLinkRow } from "../workspace/share-link";
import { DefaultDeviceCtx, useOpenLivePane, useOpenLiveDevice } from "../workspace/context";
import type { UiApproval } from "../../../lib/chat";
import { TerminalCard } from "./terminal-card";
import { CopyChip, ToolDetail } from "./tool-details";
import { NotifyChip } from "./notify-chip";
import { isTimeTool } from "./time/parse";
import { INTEGRATION_TOOLS } from "../../integrations/parse";
import { StatusMark, ToolGlyph, UiGlyph } from "./tool-icons";
// Split out of the first load (sf3-bundle): only some tool groups show these cards.
const DelegationCard = lazyPart(async () => (await import("../code/cards")).DelegationCard, <Skeleton className="h-16 w-full rounded-[var(--r-lg)]" />);
const TimeCards = lazyPart(async () => (await import("./time")).TimeCards, <Skeleton className="h-24 w-full rounded-[var(--r-lg)]" />);
const IntegrationCards = lazyPart(async () => (await import("../../integrations")).IntegrationCards, <Skeleton className="h-24 w-full rounded-[var(--r-lg)]" />);
installSharedClock();   // one page clock for every endless working animation (lib/shared-clock.ts)

/** The tool card's Watch / View. A running cloud-browser step opens the live pane first, so the sheet shows the live
 *  browser (or "Opening the browser…") at once instead of the step replay, which has no frames until a step finishes
 *  (UX-BFM-6). A running step in the user's own browser (extension, Safari) has no live pane: the panel shows its
 *  replay. A finished group jumps to its last step's frame. Needs the chat page's OpenLivePaneCtx above the conversation. */
export function useWatchBrowser(): (running: boolean, call: Pick<ToolCall, "id" | "name" | "args">) => void {
  const ws = useWorkspace();
  const openPane = useOpenLivePane();
  return (running, call) => {
    if (!running) return ws.focusCall(call.id);
    if (browserAction(call.name, call.args)?.where === "cloud") openPane?.();
    ws.show("browser");
  };
}

/** Re-renders every `ms` while `on` (live durations). */
export function useNow(on: boolean, ms = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [on, ms]);
  return now;
}

/** Collapsible body (.vx-collapse: grid rows 0fr → 1fr). Content mounts on first open and stays, so closing animates too. */
export function Collapse({ open, id, children, className }: { open: boolean; id?: string; children: React.ReactNode; className?: string }) {
  const [mounted, setMounted] = useState(open);
  useEffect(() => { if (open) setMounted(true); }, [open]);
  return (
    <div id={id} className={cx("vx-collapse ct-collapse", className)} data-open={open} aria-hidden={!open} inert={!open || undefined}>
      <div className="ct-collapse-inner">{mounted && children}</div>
    </div>
  );
}

/**
 * The mark in front of a line: the neutral spinner that morphs into a muted check / a cross (the same element throughout,
 * so a step that finishes never remounts and the rotation never restarts). The mascot no longer stands in for it (owner
 * 2026-11-27: one calm spinner, never a second "Thinking…" row with Vixi).
 */
export function LineMark({ status }: { status: "running" | "done" | "failed" }) {
  return <span className="ct-line-lead"><StatusMark status={status} className="size-3.5" /></span>;
}

/** A legacy reminder or scheduled job that was just set (the place to offer turning notifications on). automation_create shows the automation card instead (chat/time). */
function isScheduleCreate(c: ToolCall): boolean {
  if (c.name === "cronjob" || c.name === "schedule") return true;
  if (c.name !== "cronjob_manage") return false;
  const act = c.args?.action;
  return act == null || act === "" || (typeof act === "string" && act.toLowerCase() === "create");
}

/** node_run / terminal / process: drawn as a terminal block (chat/terminal-card.tsx). */
export function isTerminalCall(c: Pick<ToolCall, "name" | "args" | "preview">): boolean {
  return describeTool(c.name, c.args, c.preview).category === "terminal";
}
/** The computer a computer step named (`node` arg, or the result's), else null (the chat's default). */
function computerDevice(c: ToolCall): string | null {
  const n = c.args?.node ?? (c.result?.json as { node?: unknown } | undefined)?.node;
  return typeof n === "string" && n.trim() ? n.trim() : null;
}

/** Counts for a group's one summary line: commands (terminal calls drawn as commands), the other steps in order, and how
 *  many failed (a denied or non-zero command, a failed step; the person's Stop is never a failure) or were stopped. Pure. */
export function tallyGroup(calls: ToolCall[], isCommand: (c: ToolCall) => boolean, answered?: ReadonlyMap<string, Pick<UiApproval, "state">>): { commands: number; others: ToolCall[]; failed: number; stopped: number } {
  let commands = 0, failed = 0, stopped = 0;
  const others: ToolCall[] = [];
  for (const c of calls) {
    if (c.stopped) stopped++;
    if (isCommand(c)) {
      commands++;
      const o = commandOutcome(c, answered?.get(c.id));
      if (o === "failed" || o === "denied") failed++;
    } else {
      others.push(c);
      if (c.status === "failed" && !c.stopped) failed++;
    }
  }
  return { commands, others, failed, stopped };
}

/**
 * One group of consecutive tool calls (any text Vixi writes between steps starts a new group, lib/chat.ts turnParts), drawn
 * like Claude Code: ONE muted line that says what was done ("Ran 6 commands and read a file · 1 failed · 12s") and opens in
 * place to every step in order. While the group is the turn's live spot its line names the running step with the spinner;
 * a command that runs or waits for the person's OK is its terminal card under the line, so its output is visible as it
 * comes. A lone finished command is its own line (CommandLine). Failures are muted words on the line, findable in the rows.
 */
export const ToolGroup = memo(function ToolGroup({ calls, turnCalls, live, last = false, answered, held }: {
  calls: ToolCall[]; turnCalls: ToolCall[]; live: boolean; last?: boolean; caretId?: string;
  /** Commands that wait for the person's OK: the approval card is their one place, so they draw nothing of their own. */
  held?: ReadonlySet<string>;
  /** Answered approval cards folded into their command (S2, approval-fold.ts): call id → the card. */
  answered?: ReadonlyMap<string, UiApproval>;
}) {
  const t = useT("app.chat.tools");
  const [chosen, setChosen] = useState<boolean | null>(null);
  const watchBrowser = useWatchBrowser();
  const openLiveDevice = useOpenLiveDevice();
  const defDevice = useContext(DefaultDeviceCtx);
  const td = useT("app.chat.devices.tools");
  const bodyId = useId();
  const visible = useMemo(() => calls.filter((c) => !describeTool(c.name, c.args, c.preview).quiet && !held?.has(c.id)), [calls, held]);
  // A page fetched with curl, or a command that failed only for a missing tool, is an ordinary step row, not a command.
  const isCommand = (c: ToolCall) => isTerminalCall(c) && !isQuietCommand(c, answered?.get(c.id));
  const { active, done } = useMemo(() => splitCommands(visible.filter(isCommand), answered), [visible, answered]);   // eslint-disable-line react-hooks/exhaustive-deps
  const folded = useMemo(() => visible.filter((c) => !active.includes(c)), [visible, active]);
  const running = runningCall(visible);
  // Element labels from the page snapshot ("combobox “Where to?”") for browser rows; reading a page names its host.
  const { targets, places } = useMemo(() => {
    const tg = new Map<string, string>(), p = new Map<string, string>();
    for (const f of browserFrames(turnCalls)) {
      if (f.target) tg.set(f.callId, f.target);
      const k = f.action.kind;
      const host = hostname(f.url);
      if (host && (k === "snapshot" || k === "read" || k === "screenshot" || k === "vision" || k === "scroll" || k === "wait" || k === "images")) p.set(f.callId, host);
    }
    return { targets: tg, places: p };
  }, [turnCalls]);
  const now = useNow(!!running);
  const working = live && last;
  // The group folds again when the turn ends, whatever the person opened while it ran.
  const wasWorking = useRef(working);
  useEffect(() => { if (settlesWhenDone(wasWorking.current, working)) setChosen(null); wasWorking.current = working; }, [working]);
  if (!visible.length) return null;

  const tally = tallyGroup(folded, isCommand, answered);
  const n = folded.length;
  const stepRunning = running && !isCommand(running) ? running : null;
  const status: "running" | "done" | "failed" = stepRunning ? "running" : n > 0 && tally.failed === n ? "failed" : "done";
  const dur = groupDuration(folded, running ? now : undefined);
  const open = chosen ?? false;
  const single = n === 1 && !stepRunning ? folded[0]! : null;
  const loneCommand = single && isCommand(single) ? single : null;

  let text: string;
  if (stepRunning) {
    const l = callLabel(stepRunning, "running");
    text = `${[l.label.replace(/…$/, ""), l.target ?? targets.get(stepRunning.id)].filter(Boolean).join(" ")}…`;
  } else if (single) {
    const l = callLabel(single, "done");
    text = [l.label, l.target ?? places.get(single.id)].filter(Boolean).join(" ");
  } else {
    text = summarizeKinds(tally.others, undefined, tally.commands ? t("commands.ran", { count: tally.commands }) : undefined) || t("steps", { count: n });
  }
  const lonePlain = single && !loneCommand && single.status === "failed" && !single.stopped ? plainFailure(single) : null;
  const loneWhy = lonePlain ? ("kind" in lonePlain ? t(`why.${lonePlain.kind}`) : lonePlain.text) : null;

  // Browser groups get a direct way into the live browser view (the dock only opens by itself on desktop).
  const lastBrowser = [...visible].reverse().find((c) => describeTool(c.name, c.args, c.preview).category === "browser");
  const turnBrowser = [...turnCalls].reverse().find((c) => describeTool(c.name, c.args, c.preview).category === "browser");
  const watch = lastBrowser && turnBrowser?.id === lastBrowser.id && (
    <button type="button" onClick={() => watchBrowser(!!running, lastBrowser)} className="btn btn-ghost btn-sm" data-live={!!running || undefined}
      aria-label={running ? t("watchLive") : t("openBrowser")} data-testid="watch-browser">
      {running ? t("watch") : t("view")}
    </button>
  );
  // Computer steps: straight into the Live pane on that computer (devices-live §E5).
  const lastComputer = [...visible].reverse().find((c) => c.name === "computer_use");
  const computerRunning = lastComputer?.status === "running";
  const deviceName = lastComputer ? computerDevice(lastComputer) ?? (defDevice?.name || null) : null;
  const watchComputer = lastComputer && openLiveDevice && (
    <button type="button" onClick={() => openLiveDevice({ callId: lastComputer.id, name: computerDevice(lastComputer) })} className="btn btn-ghost btn-sm" data-live={computerRunning || undefined}
      aria-label={deviceName ? `${td("watchLive")} · ${deviceName}` : td("watchLive")} data-testid="watch-computer">
      {td("watchLive")}
    </button>
  );
  const sched = visible.some((c) => isScheduleCreate(c) && c.status === "done");
  const extras = (watch || watchComputer || sched) ? <>{watch}{watchComputer}{sched && <NotifyChip />}</> : null;

  return (
    <div className="ct-steps vx-rise" data-testid="tool-group" data-status={running ? "running" : status} data-folded={(!open && n >= 2) || undefined}
      data-stopped={(!running && n > 0 && tally.stopped === n) || undefined}>
      {loneCommand ? (
        <CommandLine call={loneCommand} answered={answered?.get(loneCommand.id)} extras={extras} />
      ) : n > 0 && (
        <div className="ct-line-row">
          <button
            type="button" className="ct-line" data-status={status} data-stopped={(n > 0 && tally.stopped === n) || undefined} aria-expanded={open} aria-controls={bodyId}
            onClick={() => setChosen(!open)} title={open ? t("hideSteps") : t("showSteps")} data-testid="steps-line"
          >
            <LineMark status={status} />
            <span className={cx("ct-line-text", stepRunning && "vx-sheen")} aria-live="off">{text}</span>
            {stepRunning && n >= 2 && <span className="ct-line-dur">· {t("steps", { count: n })}</span>}
            {!stepRunning && loneWhy && <span className="ct-line-bad min-w-0 truncate">· {loneWhy}</span>}
            {!stepRunning && !loneWhy && tally.failed > 0 && tally.failed < n && <span className="ct-line-bad shrink-0" data-testid="group-failed">· {t("failedCount", { count: tally.failed })}</span>}
            {!stepRunning && tally.stopped > 0 && <span className="shrink-0">· {t("stopped")}</span>}
            {dur && <span className="ct-line-dur">· {dur}</span>}
            <UiGlyph name="chevron" className="ct-chev" strokeWidth={2} />
          </button>
          {extras}
        </div>
      )}
      {n > 0 && !loneCommand && (
        <Collapse open={open} id={bodyId}>
          {single ? (
            <StepDetail call={single} turnCalls={turnCalls} live={live} />
          ) : (
            <ol className="ct-rows" aria-label={open ? t("stepDetails") : t("stepsLabel")}>
              {folded.map((c) => isCommand(c)
                ? <CommandRow key={c.id} call={c} answered={answered?.get(c.id)} />
                : <ToolRow key={c.id} call={c} turnCalls={turnCalls} live={live} element={targets.get(c.id) ?? places.get(c.id)} />)}
            </ol>
          )}
        </Collapse>
      )}
      {n === 0 && extras && <div className="ct-line-row">{extras}</div>}
      {active.length > 0 && <div className={cx("flex flex-col gap-3", n > 0 && "mt-2")} data-testid="terminal-list" data-working={working || undefined}>{active.map((c) => <TerminalCard key={c.id} call={c} answered={answered?.get(c.id)} />)}</div>}
      {/* Calendar / Todos / Automations results as cards (event, find-time slots, todos, automation, plan my day). */}
      {visible.some((c) => c.status === "done" && isTimeTool(c.name)) && <TimeCards calls={visible} />}
      {/* Weather and maps results (components/integrations, F5/F6). */}
      {visible.some((c) => c.status === "done" && INTEGRATION_TOOLS.has(c.name)) && <IntegrationCards calls={visible} />}
    </div>
  );
});

/** A finished command inside an opened group: a step row like the others (terminal glyph, "Ran a command", its first line),
 *  opening to the command and its output (the terminal card). */
function CommandRow({ call, answered }: { call: ToolCall; answered?: UiApproval }) {
  const t = useT("app.chat.tools");
  const [open, setOpen] = useState(false);
  const id = useId();
  const outcome = commandOutcome(call, answered);
  const { text, more } = commandFirstLine(callCmd(call));
  const dur = call.startedAt && call.endedAt ? formatDuration(call.endedAt - call.startedAt) : "";
  return (
    <li className="ct-row" data-testid="command-line" data-outcome={outcome} data-status={outcome === "failed" || outcome === "denied" ? "failed" : "done"}>
      <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)} className="ct-row-btn" title={open ? t("commands.hide") : t("commands.show")}>
        <ToolGlyph name="terminal" className="ct-row-icon" />
        <span className="ct-row-text" aria-live="off">
          {t(`command.${outcome === "done" ? "ran" : outcome}`)}
          {text && <>{" "}<code className="ct-row-target ct-cmd-first" dir="ltr">{text}{more ? " …" : ""}</code></>}
          {dur && <span className="ct-row-dur">{dur}</span>}
        </span>
        <UiGlyph name="chevron" className="ct-chev" strokeWidth={2} />
      </button>
      <Collapse open={open} id={id}><div className="ct-detail"><TerminalCard call={call} answered={answered} /></div></Collapse>
    </li>
  );
}

/** A command's one-line form: its first non-empty line, cut at 90 characters; `more` when anything was left out (heredocs, chains of lines). */
export function commandFirstLine(cmd: string | null | undefined, max = 90): { text: string; more: boolean } {
  const lines = String(cmd ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
  const first = lines[0] ?? "";
  const cut = first.length > max;
  return { text: cut ? first.slice(0, max).trimEnd() : first, more: cut || lines.length > 1 };
}
const callCmd = (c: ToolCall): string => {
  const a = c.args ?? {};
  return typeof a.command === "string" ? a.command : typeof a.cmd === "string" ? a.cmd : c.preview && !/\(…\)$/.test(c.preview) ? c.preview : "";
};
/** True the moment a working group stops working: the person's open/close choice is dropped and the list folds. */
export function settlesWhenDone(wasWorking: boolean, working: boolean): boolean { return wasWorking && !working; }
/** What a finished command folds into, in the order the rules apply: the person said no, it was stopped, it failed, it ran. */
export function commandOutcome(c: ToolCall, a?: Pick<UiApproval, "state">): "denied" | "failed" | "stopped" | "done" {
  if (a?.state === "denied") return "denied";
  if (c.stopped) return "stopped";
  const code = terminalOutput(c.result)?.exitCode;
  return c.status === "failed" || (typeof code === "number" && code !== 0) ? "failed" : "done";
}
/** Which commands show as a card (running, or waiting for the person's OK) and which fold into a line. Pure (tested). */
export function splitCommands(terms: ToolCall[], answered?: ReadonlyMap<string, Pick<UiApproval, "state">>): { active: ToolCall[]; done: ToolCall[] } {
  const needs = (c: ToolCall) => c.status === "running" || ["pending", "sending"].includes(answered?.get(c.id)?.state ?? "");
  return { active: terms.filter(needs), done: terms.filter((c) => !needs(c)) };
}

/**
 * One finished command: ONE quiet line (mark, "Ran a command", its first line, the time from 2 s, failed or denied said),
 * the same `ct-line` as every step; opening it shows the command and its output in place (the terminal card).
 */
function CommandLine({ call, answered, extras }: { call: ToolCall; answered?: UiApproval; extras?: React.ReactNode }) {
  const t = useT("app.chat.tools");
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  const outcome = commandOutcome(call, answered);
  const bad = outcome === "failed" || outcome === "denied";
  const { text, more } = commandFirstLine(callCmd(call));
  const ms = call.startedAt && call.endedAt ? call.endedAt - call.startedAt : 0;
  return (
    <div className="ct-cmd" data-testid="command-line" data-outcome={outcome}>
      <div className="ct-line-row">
        <button type="button" className="ct-line ct-line-quiet" data-status={bad ? "failed" : "done"} aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen(!open)} title={open ? t("commands.hide") : t("commands.show")}>
          <LineMark status={bad ? "failed" : "done"} />
          <span className="ct-line-text">
            {t(`command.${outcome === "done" ? "ran" : outcome}`)}
            {text && !open && <code className="ct-line-kinds ct-cmd-first" dir="ltr"> · {text}{more ? " …" : ""}</code>}
          </span>
          {ms >= 2000 && <span className="ct-line-dur">· {formatDuration(ms)}</span>}
          <UiGlyph name="chevron" className="ct-chev" strokeWidth={2} />
        </button>
        {extras}
      </div>
      <Collapse open={open} id={bodyId}><div className="mt-2"><TerminalCard call={call} answered={answered} /></div></Collapse>
    </div>
  );
}

/**
 * The turn's setup lookups (tool and skill discovery, a memory read): never rows in the steps, but never silently dropped
 * either. One quiet line says how many there were and opens in place to every one of them, with its detail.
 */
export const SetupSteps = memo(function SetupSteps({ calls, turnCalls, live }: { calls: ToolCall[]; turnCalls: ToolCall[]; live: boolean }) {
  const t = useT("app.chat.tools");
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  if (!calls.length) return null;
  const running = !!runningCall(calls);
  const failed = calls.filter((c) => c.status === "failed" && !c.stopped).length;
  return (
    <div className="ct-steps ct-setup-steps vx-rise" data-testid="setup-steps" data-status={running ? "running" : failed ? "failed" : "done"}>
      <div className="ct-line-row">
        <button type="button" className="ct-line ct-line-quiet" aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen(!open)} title={open ? t("setup.hide") : t("setup.show")} data-testid="setup-line">
          <LineMark status={running ? "running" : failed === calls.length ? "failed" : "done"} />
          <span className="ct-line-text">{t("setup.steps", { count: calls.length })}</span>
          {failed > 0 && failed < calls.length && <span className="ct-line-bad shrink-0">· {t("failedCount", { count: failed })}</span>}
          <UiGlyph name="chevron" className="ct-chev" strokeWidth={2} />
        </button>
      </div>
      <Collapse open={open} id={bodyId}>
        <ol className="ct-rows" aria-label={t("setup.steps", { count: calls.length })}>
          {calls.map((c) => <ToolRow key={c.id} call={c} turnCalls={turnCalls} live={live} />)}
        </ol>
      </Collapse>
    </div>
  );
});

/** The setup lookups' rows without their own line (the turn's "Thought" line carries them: one line for the preparation). */
export function SetupRows({ calls, turnCalls, live }: { calls: ToolCall[]; turnCalls: ToolCall[]; live: boolean }) {
  const t = useT("app.chat.tools");
  return <ol className="ct-rows" aria-label={t("setup.steps", { count: calls.length })}>{calls.map((c) => <ToolRow key={c.id} call={c} turnCalls={turnCalls} live={live} />)}</ol>;
}

/** Landscape thumbnail of a computer step's screenshot; nothing when it is gone (retention) or fails to load. */
function ShotThumb({ id, title }: { id: string; title: string }) {
  const { url, loading } = useFileUrl(id, { thumb: true });
  if (loading) return <Skeleton className="h-5 w-8 shrink-0 rounded-[4px]" />;
  if (!url) return null;
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={url} alt="" title={title} data-testid="computer-shot-thumb" className="ct-row-thumb" />;
}

/** What a step opens: its detail (tool-details.tsx), then Copy and Pin to side panel. */
function StepDetail({ call: shown, turnCalls, live }: { call: ToolCall; turnCalls: ToolCall[]; live: boolean }) {
  const t = useT("app.chat.tools");
  const ws = useWorkspace();
  // A step from history may hold a preview of its output: opening it reads the whole one (once, cached); Copy and Pin use it.
  const { call, loading, failed } = useFullCall(shown);
  const app = useAppOptional();
  const ref = shown.result?.partial;
  const link = call.name === "share_file" && call.status === "done" ? publicLinkOf(call.result?.json) : null;
  const dg = call.name === "code_delegate" ? delegationJson(call.result?.json) : null;
  return (
    <div className="ct-detail">
      {dg && <DelegationCard d={delegationOfCard(dg, typeof call.args?.task === "string" ? (call.args.task as string).slice(0, 200) : undefined)} />}
      {link && <PublicLinkRow link={link} />}
      <ToolDetail call={call} turnCalls={turnCalls} live={live} onOpenBrowser={() => ws.focusCall(call.id)} />
      <div className="ct-detail-acts">
        <CopyChip text={() => (loading && ref && app ? app.client.toolOutput(ref).then((r) => callCopyText({ ...shown, result: r }), () => callCopyText(shown)) : callCopyText(call))} withLabel />
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => ws.pinTool(call)}>
          <UiGlyph name="pin" className="size-4" />{t("pin")}
        </button>
        {loading && <span className="ct-detail-note vx-fade" role="status" data-testid="full-output-loading"><Spinner className="size-3.5" />{t("output.loading")}</span>}
        {failed && <span className="ct-detail-note vx-fade" role="status" data-testid="full-output-failed">{t("output.failed")}</span>}
      </div>
    </div>
  );
}

/** One step: a 16 px tool glyph, what it did, on what, how long. Neutral; only a failure takes colour. Opens its detail. */
const ToolRow = memo(function ToolRow({ call, turnCalls, live, element }: { call: ToolCall; turnCalls: ToolCall[]; live: boolean; element?: string }) {
  const t = useT("app.chat.tools");
  const [open, setOpen] = useState(call.name === "code_delegate");   // the delegation card shows by default
  const id = useId();
  const d = describeTool(call.name, call.args, call.preview);
  const l = callLabel(call);
  // Browser rows: the element from the page snapshot, else the click's preview ("Check out" for an x/y click).
  const ba = d.category === "browser" ? browserAction(call.name, call.args) : null;
  // A stored file shows by name ("a file" until its metadata arrives; cached per id, shared with the file chips).
  const file = useFileMeta(d.fileId);
  const target = d.category === "terminal" && d.icon !== "globe" ? undefined : file?.name ?? l.target ?? element ?? (ba && !ba.script && (ba.kind === "click" || ba.kind === "select") && call.preview ? `“${call.preview}”` : undefined);
  const dur = call.startedAt && call.endedAt ? formatDuration(call.endedAt - call.startedAt) : "";
  const mono = d.category === "code";
  const status = call.status === "running" ? "running" : call.status === "failed" ? "failed" : "done";
  const plain = call.stopped ? null : plainFailure(call);
  const why = plain ? ("kind" in plain ? t(`why.${plain.kind}`) : plain.text) : null;
  // "Looked at <file>": a small thumbnail of what Vixi opened (the tool result carries the picture / page renders).
  const looked = call.name === "file_inspect" || call.name === "vision_analyze" || ba?.kind === "screenshot";
  const thumbs = looked ? (call.result?.images ?? []).map((s) => shotSrc(s)).filter((s): s is string => !!s) : [];
  // share_file public: true → the link, with Copy and Stop sharing right under the step (docs/FILES.md §6).
  const link = call.name === "share_file" && status === "done" ? publicLinkOf(call.result?.json) : null;
  // Computer steps: the window as it was after the step (a stored file, so it is still there after a reload).
  const shotId = call.name === "computer_use" ? call.result?.screenshotFile : undefined;
  const defDev = useContext(DefaultDeviceCtx);
  const onDevice = call.name === "computer_use" ? computerDevice(call) ?? (defDev?.name || null) : null;
  const tdv = useT("app.chat.devices.tools");
  return (
    <li className="ct-row" data-testid="tool-pill" data-status={call.status} data-stopped={call.stopped || undefined} data-cat={d.category}>
      <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)} className="ct-row-btn" title={target ? `${l.label} ${target}` : l.label}>
        <ToolGlyph name={d.icon} className="ct-row-icon" />
        <span className="ct-row-text" aria-live="off">
          {l.label}{target && <>{" "}<span className={cx("ct-row-target", mono && "font-mono text-fs-13")}>{target}</span></>}
          {onDevice && <span className="ct-row-target" data-testid="computer-device"> {tdv("onDevice", { name: onDevice })}</span>}
          {dur && <span className="ct-row-dur">{dur}</span>}
        </span>
        {thumbs.length > 0 && (
          <span className="flex shrink-0 items-center gap-1" data-testid="looked-thumbs" aria-label={t("imagesViewed", { count: thumbs.length })}>
            {thumbs.slice(0, 3).map((src, i) => (
              // eslint-disable-next-line @next/next/no-img-element
              <img key={i} src={src} alt="" className="ct-row-thumb ct-row-thumb-sq" />
            ))}
            {thumbs.length > 3 && <span className="text-fs-12 text-faint-text">+{thumbs.length - 3}</span>}
          </span>
        )}
        {shotId && <ShotThumb id={shotId} title={t("computerShot")} />}
        {call.status === "failed" && (call.stopped
          ? <span className="ct-row-why" data-testid="tool-stopped">{t("stopped")}</span>
          : <span className="ct-row-why" title={why ?? undefined}>{why ? t("failedWhy", { reason: why }) : t("failed")}</span>)}
        <UiGlyph name="chevron" className="ct-chev" strokeWidth={2} />
      </button>
      {status === "running" && call.progress && <ToolProgressLine progress={call.progress} />}
      {link && !open && <div className="ct-detail !pt-0"><PublicLinkRow link={link} /></div>}
      <Collapse open={open} id={id}><StepDetail call={call} turnCalls={turnCalls} live={live} /></Collapse>
    </li>
  );
});

/** A running call's live progress (tool.progress): the tool's own message and, when it knows its total, a bar + percent. */
function ToolProgressLine({ progress }: { progress: NonNullable<ToolCall["progress"]> }) {
  const t = useT("app.chat.tools");
  const pct = progress.percent;
  return (
    <div className="ct-progress" data-testid="tool-progress">
      {(progress.message || pct !== null) && (
        <div className="ct-progress-text">
          <span className="min-w-0 flex-1 truncate" title={progress.message ?? undefined}>{progress.message}</span>
          {pct !== null && <span className="ct-line-dur">{t("progressPercent", { percent: pct })}</span>}
        </div>
      )}
      {pct !== null && (
        <div className="ct-progress-bar" role="progressbar" aria-label={t("progressLabel")} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
          <span style={{ transform: `scaleX(${pct / 100})` }} />
        </div>
      )}
    </div>
  );
}

function publicLinkOf(j: unknown): { id: string; url: string; expiresAt: string; fileId?: string } | null {
  const l = j && typeof j === "object" ? (j as { link?: unknown }).link : null;
  if (!l || typeof l !== "object") return null;
  const { id, url, expiresAt } = l as Record<string, unknown>;
  const fid = (j as { id?: unknown }).id;
  return typeof id === "string" && typeof url === "string" && /^https:\/\//.test(url) && typeof expiresAt === "string"
    ? { id, url, expiresAt, ...(typeof fid === "string" && FILE_ID_RE.test(fid) ? { fileId: fid } : {}) } : null;
}

/** The `card` of a code_delegate result: the result json is the tool's reply, `{ok, card}` or `{error, card}`. */
function delegationJson(j: unknown): DelegationCardJson | null {
  const c = j && typeof j === "object" ? (j as { card?: unknown }).card : null;
  return c && typeof c === "object" && (c as DelegationCardJson).card === "delegation" ? (c as DelegationCardJson) : null;
}
