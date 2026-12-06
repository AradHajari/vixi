"use client";
// One task, everywhere a task is listed: the Tasks page, the Today panel in Calendar and an agent's page.
// Closed: a springy check, the title, a quiet line of facts (late, priority, repeats, steps) and, for a task Vixi or an
// agent owns, who has it, what its work is doing and the one-line result. Open (click the row, or Enter / Space on it):
// the same row grows in place into its editor (task-editor.tsx); Esc or a click elsewhere closes it.
// Touch: swipe right to complete, left to time-block (where the screen can). Desktop: drag by the grip to reorder, drag
// the row onto the calendar to time-block.
import { memo, useEffect, useRef, useState, type CSSProperties } from "react";
import type { TodoDto } from "@hermes/client";
import { isAiActive } from "../../lib/time-store";
import Link from "../../platform/router";
import { cx, Spinner } from "../ui";
import { Icon } from "../app/icons";
import { useLocale, useT } from "../i18n/provider";
import { fmtTime } from "../calendar/dates";
import { TODO_MIME } from "../calendar/time-grid";
import { AutoText, Fold, OwnerChip, RunBadge, fmtTaskDay, repeatOf, useTaskScope } from "./task-parts";
import { SubtaskList, TaskDetails, TaskNotes } from "./task-editor";

/** The grip's tooltip: the keys that do what the drag does (key names only, the same in every language). */
const MOVE_KEYS = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform) ? "⌥ ↑ ↓" : "Alt ↑ ↓";

export interface RowGrip { onPointerDown: (e: React.PointerEvent) => void; onPointerMove: (e: React.PointerEvent) => void; onPointerUp: () => void; onPointerCancel: () => void }

export interface TaskRowProps {
  td: TodoDto;
  /** Its steps (todos with this one as parent), in order. */
  subtasks?: TodoDto[];
  open: boolean;
  /** Open this row's editor (its id) or close it (null). */
  onOpen: (id: string | null) => void;
  onCheck: (t: TodoDto, done: boolean) => void;
  /** Time-block it on the calendar (the Today panel); without it the row has no Schedule action. */
  onSchedule?: (t: TodoDto) => void;
  /** Show the day it is set for (lists that are not already grouped by day). */
  showDay?: boolean;
  /** The time of its calendar block or its due time. */
  time?: string | null;
  /** The row was just ticked: it stays in place while the check draws ("checked"), then folds away ("out"). */
  leaving?: "checked" | "out";
  style?: CSSProperties; lifted?: boolean; grip?: RowGrip;
  /** Move it one place up (-1) or down (1): Alt + arrow on the row, where the order is the person's. */
  onMove?: (dir: -1 | 1) => void;
}

export const TaskRow = memo(function TaskRow({ td, subtasks, open, onOpen, onCheck, onSchedule, showDay, time, leaving, style, lifted, grip, onMove }: TaskRowProps) {
  const t = useT("app.tasks");
  const locale = useLocale();
  const { store, byId, lists, today } = useTaskScope();
  const done = !!td.doneAt || !!leaving;
  const due = td.dueDate ?? (td.dueAt ? localDay(td.dueAt) : null);
  const late = !done && !!due && due < today;
  const ai = td.assignee === "vixi";
  const active = !leaving && isAiActive(td);
  const agent = byId(td.agentId);
  const multiList = lists.filter((l) => l.visible !== false).length > 1;
  const list = multiList ? lists.find((l) => l.id === td.listId) : undefined;
  const day = showDay && !done ? (td.plannedFor && td.plannedFor > today ? td.plannedFor : due ?? td.plannedFor) : null;
  const repeats = repeatOf(td.recurrence) !== "none";
  const steps = subtasks ?? [];
  const stepsDone = steps.filter((s) => s.doneAt).length;
  const clock = time ?? (td.dueAt ? fmtTime(Date.parse(td.dueAt), locale) : null);

  const row = useRef<HTMLLIElement>(null);
  const opener = useRef<HTMLDivElement>(null);
  const sw = useRef<{ x0: number; y0: number; dx: number; id: number; on: boolean } | null>(null);
  const swiped = useRef(0);
  const [swipe, setSwipe] = useState(0);
  // Touch swipe: right completes, left time-blocks. Vertical movement hands the gesture back to scrolling.
  const down = (e: React.PointerEvent) => {
    if (open || e.pointerType !== "touch" || (e.target as HTMLElement).closest("button,a,input,textarea,[data-grip]")) return;
    sw.current = { x0: e.clientX, y0: e.clientY, dx: 0, id: e.pointerId, on: false };
  };
  const mv = (e: React.PointerEvent) => {
    const s = sw.current;
    if (!s || s.id !== e.pointerId) return;
    const dx = e.clientX - s.x0, dy = e.clientY - s.y0;
    if (!s.on) { if (Math.abs(dy) > 10) { sw.current = null; return; } if (Math.abs(dx) > 12) { s.on = true; try { row.current?.setPointerCapture(e.pointerId); } catch { /* ignore */ } } else return; }
    s.dx = Math.max(onSchedule && !done ? -120 : 0, Math.min(120, dx));
    setSwipe(s.dx);
  };
  const up = () => {
    const s = sw.current;
    sw.current = null;
    setSwipe(0);
    if (!s?.on) return;
    swiped.current = Date.now();
    if (s.dx > 80) onCheck(td, !done);
    else if (s.dx < -80 && !done) onSchedule?.(td);
  };
  // Once the editor has folded out, bring all of it into view (a row opened near the bottom edge).
  useEffect(() => {
    if (!open) return;
    const i = setTimeout(() => {
      const still = typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;
      row.current?.scrollIntoView({ block: "nearest", behavior: still ? "auto" : "smooth" });
    }, 380);
    return () => clearTimeout(i);
  }, [open]);
  const toggle = () => { if (Date.now() - swiped.current > 400) onOpen(open ? null : td.id); };
  const close = () => { onOpen(null); requestAnimationFrame(() => opener.current?.focus({ preventScroll: true })); };
  // Deleted with the focus on this row: the row that takes its place gets the focus.
  const remove = () => {
    const li = row.current;
    const heir = li?.contains(document.activeElement) ? (li.nextElementSibling ?? li.previousElementSibling) as HTMLElement | null : null;
    void store.deleteTodo(td);
    if (heir) requestAnimationFrame(() => { if (heir.isConnected) heir.querySelector<HTMLElement>('[data-testid="task-open"]')?.focus({ preventScroll: true }); });
  };
  const desktopDrag = !!onSchedule && !done && !active && !open;
  const repeat = repeatOf(td.recurrence);
  const meta = ai || late || td.priority >= 2 || (td.carriedOver && !done) || !!day || repeats || steps.length > 0 || td.syncState === "error";
  const dayText = (d: string) => fmtTaskDay(d, today, locale, t);

  return (
    <li
      ref={row} className="tk-row vx-collapse" data-open={leaving !== "out"} data-done={done || undefined} data-leaving={leaving} data-lifted={lifted || undefined}
      data-pending={td.syncState !== "synced" || undefined} data-expanded={open || undefined} data-task-open={open || undefined} data-task-id={td.id} data-testid="task-row"
      style={style} onPointerDown={down} onPointerMove={mv} onPointerUp={up} onPointerCancel={() => { sw.current = null; setSwipe(0); }}
      onKeyDown={(e) => { if (e.key === "Escape" && open && !row.current?.querySelector('[role="menu"][data-state="open"]')) { e.stopPropagation(); close(); } }}
    >
      <div className="tk-row-clip">
        {swipe !== 0 && <span className="tk-swipe-bg" data-dir={swipe > 0 ? "done" : "plan"} aria-hidden><Icon name={swipe > 0 ? "check" : "clock"} className="size-4" /></span>}
        <div className="tk-card" style={swipe ? { transform: `translate3d(${swipe}px,0,0)`, transition: "none" } : undefined}>
          <div
            className="tk-row-inner" draggable={desktopDrag || undefined}
            onDragStart={desktopDrag ? (e) => { e.dataTransfer.setData(TODO_MIME, td.id); e.dataTransfer.setData("text/plain", td.title); e.dataTransfer.effectAllowed = "copy"; } : undefined}
          >
            {grip && !done && !open && <span data-grip className="tk-grip" aria-hidden title={onMove ? MOVE_KEYS : undefined} {...grip}><Icon name="grip" className="size-3" /></span>}
            {active ? (
              <span className="tk-mark" aria-hidden>
                {td.runStatus === "needs_input" ? <Icon name="alert" className="size-[18px] text-warn" /> : td.runStatus === "failed" ? <Icon name="x-circle" className="size-[18px] text-danger" />
                  : td.runStatus === "queued" ? <Icon name="clock" className="size-[18px] text-faint-text" /> : <Spinner className="size-4" />}
              </span>
            ) : (
              <button type="button" role="checkbox" aria-checked={done} className="tk-check" onClick={() => onCheck(td, !done)} aria-label={done ? t("uncheck", { title: td.title }) : t("check", { title: td.title })} data-testid="todo-check">
                <svg viewBox="0 0 18 18" aria-hidden><rect x="0.75" y="0.75" width="16.5" height="16.5" rx="5.25" className="tk-check-ring" /><path d="M5 9.3l2.6 2.6L13 6.6" className="tk-check-tick" /></svg>
              </button>
            )}
            <div className="tk-body">
              {open ? (
                <AutoText required autoFocus value={td.title} label={t("edit.title")} maxLength={500} className="tk-text" onCommit={(v) => void store.updateTodo(td, { title: v })} onEnter={close} />
              ) : (
                <div ref={opener} role="button" tabIndex={0} className="tk-open" aria-expanded={false} aria-label={t("edit.open", { title: td.title })} onClick={toggle}
                  aria-keyshortcuts={onMove && !done ? "Alt+ArrowUp Alt+ArrowDown" : undefined}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(); }
                    else if (onMove && !done && e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) { e.preventDefault(); onMove(e.key === "ArrowUp" ? -1 : 1); }
                  }} data-testid="task-open">
                  <p className="tk-text">{td.title}</p>
                </div>
              )}
              {meta && (
                <p className="tk-meta">
                  {ai && <OwnerChip td={td} byId={byId} />}
                  {ai && !leaving && <RunBadge td={td} agent={agent} today={today} dayText={dayText} />}
                  {late && <span className="badge badge-warn"><Icon name="clock" className="size-3" />{dayText(due!)}</span>}
                  {day && !late && <span className="tk-fact"><Icon name="calendar" className="size-3.5" />{dayText(day)}</span>}
                  {td.priority >= 2 && <span className={cx("badge", td.priority === 3 && "badge-danger")}>{t(`priority.${td.priority}`)}</span>}
                  {td.carriedOver && !done && <span className="badge badge-warn">{t("carriedOver")}</span>}
                  {repeats && <span className="tk-fact"><Icon name="refresh" className="size-3.5" />{t(`repeat.${repeat}`)}</span>}
                  {steps.length > 0 && <span className="tk-fact tabular-nums" title={t("edit.subtasks")}><Icon name="check-circle" className="size-3.5" />{t("steps", { done: stepsDone, total: steps.length })}</span>}
                  {td.syncState === "error" && <span className="text-danger-text">{t("notSaved")}</span>}
                  {ai && td.sessionId && <Link href={`/app?s=${encodeURIComponent(td.sessionId)}`} className="link tk-link" data-testid="task-open-chat">{t("ai.openChat")}</Link>}
                  {ai && td.runStatus === "failed" && !done && <button type="button" className="link tk-link" onClick={() => void store.runTodo(td)} data-testid="task-retry">{t("ai.retry")}</button>}
                </p>
              )}
              {ai && td.runSummary && <p className="tk-summary" data-status={td.runStatus ?? undefined} data-clamp={!open || undefined}>{td.runSummary}</p>}
            </div>
            <div className="tk-trail">
              <span className="tk-info">
                {clock && <span className="tk-time">{clock}</span>}
                {list && <span className="dot tk-list-dot" style={{ color: list.color ?? "var(--muted)" }} title={list.name}><span className="sr-only">{list.name}</span></span>}
              </span>
              {!open && (
                <span className="tk-actions">
                  {onSchedule && !done && !active && <button type="button" className="icon-btn icon-btn-sm" onClick={() => onSchedule(td)} aria-label={t("schedule", { title: td.title })} title={t("scheduleShort")}><Icon name="calendar" /></button>}
                  <button type="button" className="icon-btn icon-btn-sm" onClick={remove} aria-label={t("delete", { title: td.title })} title={t("edit.delete")}><Icon name="trash" /></button>
                </span>
              )}
            </div>
          </div>
          <Fold open={open}><TaskNotes td={td} /></Fold>
          <SubtaskList subtasks={steps} open={open} />
          <Fold open={open}><TaskDetails td={td} onClose={close} onCheck={onCheck} /></Fold>
        </div>
      </div>
    </li>
  );
});

function localDay(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
