"use client";
// "2 running in background" above the composer: processes this chat left running (a build, a dev server, a command that
// outlived its time limit), from the instance's process list (GET /u/hermes-cloud/background). Tapping it lists each
// one with its command, how long it has run and a Stop button; one that ended in the last few minutes stays listed as
// done / failed / stopped by you / stopped by Vixi (and the chip reads "1 finished" once nothing runs). A command running on
// the person's own computer (`where: "computer"`) is marked "on your computer": the turn's Stop leaves it running. Vixi itself is told when one ends
// (docs/BACKGROUND.md). Read while the chat is open, the tab is visible and Vixi is awake: on open, whenever this chat's
// activity frame arrives (processes start and end inside a turn, and an ending one starts a turn), every 5 s while
// something runs, else a slow 2 min safety net. Hidden when there is nothing to show.
import { useCallback, useEffect, useId, useState } from "react";
import { HermesApiError, SESSION_ACTIVITY, type BackgroundProcess, type FinishedBackgroundProcess, type HermesClient } from "@hermes/client";
import { useT } from "../../i18n/provider";
import { useApp } from "../app-root";
import { UiGlyph } from "./tool-icons";

const POLL_MS = 120_000;
const POLL_RUNNING_MS = 5_000;

export interface BackgroundTasks {
  running: BackgroundProcess[];
  finished: FinishedBackgroundProcess[];
  stop: (id: string) => Promise<boolean>;
  stopping: ReadonlySet<string>;
}

const newestFirst = <T extends BackgroundProcess>(a: T, b: T) => (b.startedAt ?? "").localeCompare(a.startedAt ?? "");

/** The processes of one chat, newest first. */
export function backgroundOf<T extends BackgroundProcess>(list: T[], sessionId: string | null): T[] {
  if (!sessionId) return [];
  return list.filter((p) => p.sessionId === sessionId).sort(newestFirst);
}

/** "0:42", "12:05", "1:02:09": how long it has run (locale-neutral digits). */
export function elapsed(startedAt: string | null, now: number): string {
  const t = startedAt ? Date.parse(startedAt) : NaN;
  if (!Number.isFinite(t)) return "";
  const s = Math.max(0, Math.floor((now - t) / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`;
}

/** QA-101: Stop on a process that ended since the last poll answers 404 not_found. That is not a failure: it is already
 * over, so the list just refreshes and the row moves to finished. */
export const alreadyEnded = (e: unknown): boolean => e instanceof HermesApiError && e.status === 404;

export function useBackgroundProcesses(client: HermesClient, sessionId: string | null, enabled: boolean): BackgroundTasks {
  const [running, setRunning] = useState<BackgroundProcess[]>([]);
  const [finished, setFinished] = useState<FinishedBackgroundProcess[]>([]);
  const [stopping, setStopping] = useState<ReadonlySet<string>>(new Set());
  const [kick, setKick] = useState(0);
  const { onEvent } = useApp();
  useEffect(() => {
    setRunning([]); setFinished([]);
    if (!enabled || !sessionId) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let busy = false;
    // One read at a time: a nudge during a read asks for one more read right after it (never two timer chains).
    let inflight = false, again = false;
    const tick = async () => {
      timer = null;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;   // resumes on visibilitychange
      if (inflight) { again = true; return; }
      inflight = true;
      try {
        const all = await client.backgroundTasks();
        if (!alive) return;
        const mine = backgroundOf(all.running, sessionId);
        busy = mine.length > 0;
        setRunning(mine);
        setFinished(backgroundOf(all.finished, sessionId));
        setStopping((s) => (s.size ? new Set([...s].filter((id) => mine.some((p) => p.id === id))) : s));
      } catch { /* an older instance or a blip: keep the last list */ } finally { inflight = false; }
      if (!alive) return;
      if (again) { again = false; void tick(); return; }
      timer = setTimeout(() => void tick(), busy ? POLL_RUNNING_MS : POLL_MS);
    };
    const now = () => { if (timer) { clearTimeout(timer); timer = null; } void tick(); };
    const onVisible = () => { if (document.visibilityState === "visible" && alive && timer === null) void tick(); };
    // This chat's run started or ended: read now (debounced, frames come in bursts) instead of on the next slow tick.
    let soon: ReturnType<typeof setTimeout> | null = null;
    const offAct = onEvent(SESSION_ACTIVITY, (b) => {
      if ((b as { sessionId?: unknown } | null)?.sessionId !== sessionId || soon) return;
      soon = setTimeout(() => { soon = null; if (alive) now(); }, 1_000);
    });
    void tick();
    document.addEventListener("visibilitychange", onVisible);
    return () => { alive = false; offAct(); if (soon) clearTimeout(soon); if (timer) clearTimeout(timer); document.removeEventListener("visibilitychange", onVisible); };
  }, [client, sessionId, enabled, kick, onEvent]);
  const stop = useCallback(async (id: string) => {
    setStopping((s) => new Set(s).add(id));
    try {
      await client.stopBackgroundProcess(id);
      setTimeout(() => setKick((k) => k + 1), 1500);   // the gateway stops it within a second: refresh the list
      return true;
    } catch (e) {
      setStopping((s) => { const n = new Set(s); n.delete(id); return n; });
      if (alreadyEnded(e)) { setKick((k) => k + 1); return true; }
      return false;
    }
  }, [client]);
  return { running, finished, stop, stopping };
}

/** How a finished process reads: stopped by you (a Stop in the app) / by Vixi (it closed it), done, failed or stopped. */
export function finishedKey(p: Pick<FinishedBackgroundProcess, "stoppedBy" | "exitCode">): "stoppedByYou" | "stoppedByVixi" | "ok" | "failed" | "stopped" {
  if (p.stoppedBy === "user") return "stoppedByYou";
  if (p.stoppedBy === "vixi") return "stoppedByVixi";
  return p.exitCode === 0 ? "ok" : p.exitCode == null ? "stopped" : "failed";
}

function FinishedState({ p }: { p: FinishedBackgroundProcess }) {
  const t = useT("app.chat.background");
  const key = finishedKey(p);
  if (key === "stoppedByYou" || key === "stoppedByVixi") return <span className="shrink-0 text-muted">{t(key)}</span>;
  if (p.exitCode === 0) return <span className="inline-flex shrink-0 items-center gap-1 text-muted"><UiGlyph name="check" className="size-3.5 text-success" strokeWidth={2} />{t("ok")}</span>;
  return <span className="shrink-0 text-danger-text">{p.exitCode == null ? t("stopped") : t("failed", { code: p.exitCode })}</span>;
}

function OnComputer({ p }: { p: BackgroundProcess }) {
  const t = useT("app.chat.background");
  return <span className="shrink-0 text-muted" title={p.node ?? undefined} data-testid="background-on-computer">{t("onComputer")}</span>;
}

export function BackgroundChip({ tasks }: { tasks: BackgroundTasks }) {
  const t = useT("app.chat.background");
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const id = useId();
  const { running, finished, stop, stopping } = tasks;
  useEffect(() => {
    if (!open || !running.length) return;
    const iv = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(iv);
  }, [open, running.length]);
  if (!running.length && !finished.length) return null;
  const label = running.length ? t("running", { count: running.length }) : t("finished", { count: finished.length });
  const onStop = async (pid: string) => {
    setFailed(null);
    if (!(await stop(pid))) setFailed(pid);
  };
  return (
    <div className="ct-rail vx-fade" data-testid="background-chip">
      <button
        type="button" aria-expanded={open} aria-controls={id} onClick={() => { setOpen((o) => !o); setNow(Date.now()); }}
        className="ct-rail-row" title={[...running, ...finished].map((p) => p.command).join("\n")}
      >
        {running.length
          ? <span aria-hidden className="dot text-accent" data-live />
          : <UiGlyph name="check" className="size-4 shrink-0 text-success" strokeWidth={2} />}
        <span className="ct-rail-text" aria-live="polite">{label}</span>
        <UiGlyph name="chevron" className="ct-chev" strokeWidth={2} />
      </button>
      <div id={id} className="vx-collapse" data-open={open} aria-hidden={!open} inert={!open || undefined}>
        {/* The collapsing child is this plain wrapper: the list's own padding would otherwise show as a sliver when closed. */}
        <div>
        <ul className="ct-rail-list" aria-label={t("listLabel")} data-testid="background-list">
          {running.map((p) => (
            <li key={p.id} data-testid="background-running">
              <span aria-hidden className="dot text-accent" />
              {p.kind === "turn"
                // A whole turn Send now moved to the background (QA-019): what was asked, and its latest text or step.
                ? <span className="min-w-0 flex-1 truncate text-text" title={p.tail ? `${p.command}\n${p.tail}` : p.command}>
                    {p.command || t("unnamed")}{p.tail ? <span className="text-muted"> · {p.tail}</span> : null}
                  </span>
                : <span className="min-w-0 flex-1 truncate font-mono text-text" title={p.command}>{p.command || t("unnamed")}</span>}
              {p.where === "computer" && <OnComputer p={p} />}
              <span className="shrink-0 tabular-nums text-muted">{elapsed(p.startedAt, now)}</span>
              {failed === p.id && <span className="shrink-0 text-danger-text" role="status">{t("stopFailed")}</span>}
              <button
                type="button" disabled={stopping.has(p.id)} onClick={() => void onStop(p.id)} title={t("stopTitle")}
                aria-label={`${t("stopTitle")}: ${p.command || t("unnamed")}`} className="btn btn-secondary btn-sm"
              >
                {stopping.has(p.id) ? t("stopping") : t("stop")}
              </button>
            </li>
          ))}
          {finished.map((p) => (
            <li key={p.id} className="pe-2" data-testid="background-finished">
              <span aria-hidden className="dot text-faint" />
              <span className="min-w-0 flex-1 truncate font-mono text-muted" title={p.command}>{p.command || t("unnamed")}</span>
              {p.where === "computer" && <OnComputer p={p} />}
              <FinishedState p={p} />
            </li>
          ))}
        </ul>
        </div>
      </div>
    </div>
  );
}
