"use client";
// Today: the daily task list inside Calendar (right panel on desktop, full screen on phones via the Today/Calendar switch).
// Sections Overdue / Today / Vixi is working on / Anytime / Done today. Natural-language add ("Call bank tomorrow 3pm
// !high #Work"), a springy check with a light haptic and a strike-through, the "all done" moment (off under reduced
// motion or in the panel menu), drag to reorder (grip), drag to the calendar to time-block (desktop), swipe on touch
// (right = done, left = time-block), Plan my day (ghost blocks on the calendar), list switcher, carried-over chip.
// The rows, their in-place editor, the sections and the add field are the Tasks page's (components/tasks): one
// implementation. This file is the panel around them.
import { useEffect, useMemo, useRef, useState } from "react";
import type { TodoDto } from "@hermes/protocol";
import { taskGroups, todaySections, type TodoSection } from "../../lib/time-store";
import { errorMessage } from "../../lib/hermes";
import Link, { useRouter } from "../../platform/router";
import { useApp } from "../app/app-root";
import { Empty, Spinner } from "../ui";
import { Icon } from "../app/icons";
import { MenuPopover } from "../app/chat/permission-menu";
import { useT, useLocale } from "../i18n/provider";
import { fmtLongDay, fmtShortDay, fromDayKey } from "../calendar/dates";
import { AllDone, DoneFold, QuickAdd, TASKS_VIEW_PREF, TaskSection, readCelebrate, useAllDone, useTasks, writeCelebrate } from "../tasks/task-list";
import { TaskScopeProvider } from "../tasks/task-parts";
import "./today.css";

export function TodayPanel({ onPlanDay, onSchedule, full = false, onClose }: {
  /** Plan my day answered: show these as ghost blocks. */
  onPlanDay: (date: string) => Promise<void>;
  /** Time-block a todo at the next free slot (swipe left / the clock button). */
  onSchedule: (t: TodoDto) => void;
  full?: boolean;
  onClose?: () => void;
}) {
  const t = useT("app.time.today");
  const tk = useT("app.tasks");
  const locale = useLocale();
  const tasks = useTasks();
  const { toast } = useApp();
  const router = useRouter();
  const { store, state, held, today, scope } = tasks;
  useEffect(() => { void store.loadTodos().catch(() => undefined); }, [store]);
  const [listId, setListId] = useState<string | null>(null);
  const sec = useMemo(() => todaySections(held, today, listId), [held, today, listId]);
  const [planning, setPlanning] = useState(false);
  const [celebrate, setCelebrate] = useState(readCelebrate);
  const [menu, setMenu] = useState(false);
  const menuRoot = useRef<HTMLDivElement>(null);
  const menuBtn = useRef<HTMLButtonElement>(null);
  const closeMenu = useMemo(() => (o?: { refocus?: boolean }) => { setMenu(false); if (o?.refocus) menuBtn.current?.focus(); }, []);
  const party = useAllDone(sec.overdue.length + sec.today.length, sec.done.length, tasks.userChecked);

  const plan = async () => {
    setPlanning(true);
    try { await onPlanDay(today); } catch (e) { store.notify({ text: errorMessage(e), kind: "error" }); } finally { setPlanning(false); }
  };
  const lists = state.lists.filter((l) => l.visible !== false);
  // A task typed with a later day ("... tomorrow") does not show in Today: say where it went and offer the way there.
  const onAdded = (made: TodoDto) => {
    const s = todaySections([made], today, null);
    if (s.overdue.length || s.today.length || s.vixi.length || s.anytime.length) return;
    if (!taskGroups([made], "upcoming", today, null).length) return;
    toast(tk("add.elsewhere", { name: tk("views.upcoming") }), "success", { ms: 6000, key: "task-added", action: { label: tk("openTasks"), onClick: () => {
      try { localStorage.setItem(TASKS_VIEW_PREF, "upcoming"); } catch { /* storage blocked: Tasks opens on its last view */ }
      router.push("/app/tasks");
    } } });
  };
  const empty = !sec.overdue.length && !sec.today.length && !sec.vixi.length && !sec.anytime.length;
  const day = fromDayKey(today);

  return (
    <section className="td-panel" data-full={full || undefined} aria-label={t("label")}>
      <header className="td-head">
        <div className="min-w-0 flex-1">
          <h2 className="td-title">{t("title")}</h2>
          <p className="td-date">{full ? fmtLongDay(day, locale) : fmtShortDay(day, locale)}</p>
        </div>
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => void plan()} disabled={planning || (!sec.today.length && !sec.overdue.length)} data-testid="plan-day">
          {planning ? <Spinner className="size-3.5" /> : <Icon name="sparkle" className="size-3.5" />}{t("planDay")}
        </button>
        <div ref={menuRoot} className="relative">
          <button ref={menuBtn} type="button" className="icon-btn" aria-haspopup="menu" aria-expanded={menu} aria-label={t("menu")} title={t("menu")} onClick={() => setMenu((m) => !m)}><Icon name="more" /></button>
          <MenuPopover open={menu} onClose={closeMenu} anchor={menuRoot} label={t("menu")} align="end" className="td-menu">
            <Link href="/app/tasks" role="menuitem" tabIndex={-1} className="menu-item" onClick={() => setMenu(false)} data-testid="open-tasks-menu"><Icon name="check-circle" />{tk("openTasks")}</Link>
            <button type="button" role="menuitemcheckbox" aria-checked={celebrate} tabIndex={-1} className="menu-item" onClick={() => { const v = !celebrate; setCelebrate(v); writeCelebrate(v); setMenu(false); }}>
              <Icon name="sparkle" />{t("celebrate")}
              {celebrate && <Icon name="check" className="menu-check" />}
            </button>
            <Link href="/app/settings#calendar" role="menuitem" tabIndex={-1} className="menu-item" onClick={() => setMenu(false)}><Icon name="sliders" />{t("settings")}</Link>
          </MenuPopover>
        </div>
        {onClose && <button type="button" className="icon-btn max-[1279px]:hidden" onClick={onClose} aria-label={t("hide")} title={t("hide")}><Icon name="sidebar" className="-scale-x-100" /></button>}
      </header>

      {lists.length > 1 && (
        <div className="td-lists" role="radiogroup" aria-label={t("lists")}>
          <button type="button" role="radio" aria-checked={!listId} className="chip chip-filter" onClick={() => setListId(null)}>{t("allLists")}</button>
          {lists.map((l) => (
            <button key={l.id} type="button" role="radio" aria-checked={listId === l.id} className="chip chip-filter" title={providerName(l.provider) || undefined} onClick={() => setListId(l.id)}>
              <span className="dot" style={{ color: l.color ?? "var(--muted)" }} aria-hidden />{l.name}
            </button>
          ))}
        </div>
      )}

      <TaskScopeProvider value={scope}>
        <QuickAdd tasks={tasks} defaults={{ plannedFor: today, listId }} placeholder={tk("add.today")} label={tk("add.label")} className="td-add" onAdded={onAdded} />

        <div className="td-scroll">
          {empty && !sec.done.length && (
            <div className="vx-fade" role="status">
              <Empty icon={<Icon name="check-circle" className="size-6" strokeWidth={1.6} />} title={t("emptyTitle")}>{tk("empty.today.body")}</Empty>
            </div>
          )}
          {(["overdue", "today", "vixi", "anytime"] as TodoSection[]).map((k) => sec[k].length > 0 && (
            <TaskSection key={k} id={`td-${k}`} title={tk(`sections.${k}`)} items={sec[k]} tasks={tasks} canReorder={k !== "vixi"} showDay={k === "vixi"} onSchedule={onSchedule} />
          ))}
          <DoneFold title={tk("sections.doneToday")} items={sec.done} tasks={tasks} />
          {celebrate && party > 0 && <AllDone key={party} text={t("allDone")} />}
          <p className="td-more"><Link href="/app/tasks" className="btn btn-ghost btn-sm" data-testid="open-tasks">{tk("openTasks")}<Icon name="chevron-right" className="size-3.5 rtl:rotate-180" /></Link></p>
        </div>
      </TaskScopeProvider>
    </section>
  );
}

function providerName(p: string): string { return p === "todoist" ? "Todoist" : p === "google_tasks" ? "Google" : p === "ms_todo" ? "To Do" : p === "caldav" ? "iCloud" : ""; }
