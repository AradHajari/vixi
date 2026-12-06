"use client";
// What opens under a task's title when its row is expanded (task-row.tsx): notes, its steps, and one quiet line of
// chips (day, priority, repeat, list, owner). Every change saves at once through the store (optimistic); nothing here
// has a Save button. Giving a task to Vixi or an agent in the owner menu is the hand-off (docs/AGENTS.md §2).
import { useCallback, useRef, useState, type ReactNode } from "react";
import type { TodoDto, TodoPatchInput } from "@hermes/client";
import { dayPatch, isAiActive, taskDay } from "../../lib/time-store";
import Link from "../../platform/router";
import { cx } from "../ui";
import { Icon } from "../app/icons";
import { MenuItem, MenuPopover } from "../app/chat/permission-menu";
import { useLocale, useT } from "../i18n/provider";
import { addDays, dayKey, fmtShortDay, fromDayKey } from "../calendar/dates";
import { AutoText, REPEATS, fmtTaskDay, nextWeek, ownerOf, repeatOf, rruleOf, useTaskScope } from "./task-parts";

const Caret = () => <svg viewBox="0 0 10 10" className="chip-caret" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M2 3.75 5 6.75l3-3" /></svg>;
const Flag = ({ className }: { className?: string }) => <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M5.5 21V4M5.5 4.5h12l-2.5 4 2.5 4h-12" /></svg>;

/** One property of a task as a chip that opens a menu under it (towards the side with room). */
function Prop({ label, icon, value, empty, disabled, testid, children }: {
  label: string; icon: ReactNode; value: string; empty?: boolean; disabled?: boolean; testid?: string;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [end, setEnd] = useState(false);
  const [up, setUp] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const close = useCallback((o?: { refocus?: boolean }) => { setOpen(false); if (o?.refocus) btn.current?.focus(); }, []);
  const toggle = () => {
    if (!open && btn.current) {
      const r = btn.current.getBoundingClientRect();
      const rtl = getComputedStyle(btn.current).direction === "rtl";
      setEnd(rtl ? r.right - 264 < 8 : r.left + 264 > window.innerWidth - 8);
      // Under the chip, unless the room there is short and there is more above.
      const below = window.innerHeight - r.bottom;
      setUp(below < 300 && r.top > below);
    }
    setOpen((o) => !o);
  };
  return (
    <div ref={root} className="tk-prop-wrap">
      <button ref={btn} type="button" className="chip tk-prop" aria-haspopup="menu" aria-expanded={open} aria-label={`${label}: ${value}`} title={label} disabled={disabled} data-empty={empty || undefined} onClick={toggle} data-testid={testid}>
        {icon}<span className="tk-prop-text">{value}</span><Caret />
      </button>
      <MenuPopover open={open} onClose={close} anchor={root} label={label} align={end ? "end" : "start"} className={cx("tk-menu", end && "tk-menu-end", up && "tk-menu-up")}>
        {children(() => close({ refocus: true }))}
      </MenuPopover>
    </div>
  );
}

/** The notes of an open task (first fold, right under the title). */
export function TaskNotes({ td }: { td: TodoDto }) {
  const t = useT("app.tasks");
  const { store } = useTaskScope();
  return (
    <div className="tk-notes">
      <AutoText multiline value={td.notes ?? ""} label={t("edit.notes")} placeholder={t("edit.notesPlaceholder")} maxLength={10_000} className="tk-notes-input"
        onCommit={(v) => void store.updateTodo(td, { notes: v || null })} />
    </div>
  );
}

/** The steps of a task, nested under it: tick, rename (while the task is open) and remove. Shown closed and open. */
export function SubtaskList({ subtasks, open }: { subtasks: TodoDto[]; open: boolean }) {
  const t = useT("app.tasks");
  const { store } = useTaskScope();
  if (!subtasks.length) return null;
  return (
    <ul className="tk-subs" aria-label={t("edit.subtasks")}>
      {subtasks.map((s) => {
        const done = !!s.doneAt;
        return (
          <li key={s.id} className="tk-sub" data-done={done || undefined} data-pending={s.syncState !== "synced" || undefined}>
            <button type="button" role="checkbox" aria-checked={done} className="tk-check" onClick={() => void store.updateTodo(s, { done: !done })} aria-label={done ? t("uncheck", { title: s.title }) : t("check", { title: s.title })} data-testid="subtask-check">
              <svg viewBox="0 0 18 18" aria-hidden><rect x="0.75" y="0.75" width="16.5" height="16.5" rx="5.25" className="tk-check-ring" /><path d="M5 9.3l2.6 2.6L13 6.6" className="tk-check-tick" /></svg>
            </button>
            {open
              ? <AutoText required value={s.title} label={t("edit.subtaskTitle")} maxLength={500} className="tk-text tk-sub-text" onCommit={(v) => void store.updateTodo(s, { title: v })} />
              : <p className="tk-text tk-sub-text">{s.title}</p>}
            {open && (
              <button type="button" className="icon-btn icon-btn-sm tk-sub-del" onClick={() => void store.deleteTodo(s, { quiet: true })} aria-label={t("edit.removeSubtask", { title: s.title })} title={t("edit.remove")} data-testid="subtask-delete">
                <Icon name="x" />
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** The rest of an open task (second fold): add a step, the property chips, and the row's own actions. */
export function TaskDetails({ td, onClose, onCheck }: { td: TodoDto; onClose: () => void; onCheck: (t: TodoDto, done: boolean) => void }) {
  const t = useT("app.tasks");
  const locale = useLocale();
  const { store, agents, byId, lists, today } = useTaskScope();
  const [step, setStep] = useState("");
  const dateInput = useRef<HTMLInputElement>(null);
  const done = !!td.doneAt;
  const day = taskDay(td);
  const repeat = repeatOf(td.recurrence);
  const list = lists.find((l) => l.id === td.listId);
  const owner = ownerOf(td, byId);
  const save = (patch: TodoPatchInput) => void store.updateTodo(td, patch);
  const now = fromDayKey(today);
  const days = [
    { key: "today", day: today },
    { key: "tomorrow", day: dayKey(addDays(now, 1)) },
    { key: "nextWeek", day: nextWeek(today) },
  ] as const;
  const addStep = () => {
    const v = step.trim();
    if (!v) return;
    setStep("");
    void store.addTodo({ title: v, parentId: td.id, listId: td.listId });
  };
  const pickDate = () => {
    const el = dateInput.current;
    if (!el) return;
    el.value = day ?? today;
    try { el.showPicker(); } catch { el.focus(); el.click(); }
  };
  const visibleLists = lists.filter((l) => l.visible !== false || l.id === td.listId);

  return (
    <div className="tk-details">
      <form className="tk-sub-add" onSubmit={(e) => { e.preventDefault(); addStep(); }}>
        <Icon name="plus" className="size-4" />
        <input value={step} onChange={(e) => setStep(e.target.value)} placeholder={t("edit.addSubtask")} aria-label={t("edit.addSubtask")} maxLength={500} enterKeyHint="done" data-testid="subtask-add" />
      </form>

      <div className="tk-props" role="group" aria-label={t("edit.details")}>
        <Prop label={t("edit.day")} icon={<Icon name="calendar" />} value={day ? fmtTaskDay(day, today, locale, t) : t("edit.noDay")} empty={!day} testid="task-day">
          {(close) => (
            <>
              {days.map((d) => (
                <MenuItem key={d.key} radio checked={day === d.day} onSelect={() => { save(dayPatch(td, d.day)); close(); }}>
                  <span className="tk-menu-row">{t(`day.${d.key}`)}<span className="menu-kbd">{fmtShortDay(fromDayKey(d.day), locale)}</span></span>
                </MenuItem>
              ))}
              <MenuItem onSelect={() => { close(); pickDate(); }} icon={<Icon name="calendar" className="size-[18px]" />} testid="task-day-pick">{t("day.pick")}</MenuItem>
              {day && (
                <>
                  <div className="menu-sep" role="separator" />
                  <MenuItem onSelect={() => { save(dayPatch(td, null)); close(); }} icon={<Icon name="x" className="size-[18px]" />}>{t("day.none")}</MenuItem>
                </>
              )}
            </>
          )}
        </Prop>
        {/* The native date picker, opened by "Pick a date" (it anchors to this field, which sits under the Day chip). */}
        <input ref={dateInput} type="date" className="tk-date" tabIndex={-1} aria-hidden onChange={(e) => { if (e.target.value) save(dayPatch(td, e.target.value)); }} />

        <Prop label={t("edit.priority")} icon={td.priority ? <span className="dot tk-pri" data-p={td.priority} aria-hidden /> : <Flag />} value={td.priority ? t(`priority.${td.priority}`) : t("edit.priority")} empty={!td.priority} testid="task-priority">
          {(close) => ([3, 2, 1, 0] as const).map((p) => (
            <MenuItem key={p} radio checked={td.priority === p} onSelect={() => { save({ priority: p }); close(); }} icon={p ? <span className="dot tk-pri" data-p={p} aria-hidden /> : <span className="dot tk-pri" data-p="0" aria-hidden />}>
              {t(`priority.${p}`)}
            </MenuItem>
          ))}
        </Prop>

        <Prop label={t("edit.repeat")} icon={<Icon name="refresh" />} value={repeat === "none" ? t("edit.repeat") : t(`repeat.${repeat}`)} empty={repeat === "none"} testid="task-repeat">
          {(close) => (
            <>
              {REPEATS.map((r) => <MenuItem key={r} radio checked={repeat === r} onSelect={() => { save({ recurrence: rruleOf(r) }); close(); }}>{t(`repeat.${r}`)}</MenuItem>)}
              {repeat === "custom" && <MenuItem radio checked onSelect={close}>{t("repeat.custom")}</MenuItem>}
            </>
          )}
        </Prop>

        {visibleLists.length > 1 && (
          <Prop label={t("edit.list")} icon={<span className="dot tk-list-dot" style={{ color: list?.color ?? "var(--muted)" }} aria-hidden />} value={list?.name ?? t("edit.list")} testid="task-list">
            {(close) => visibleLists.map((l) => (
              <MenuItem key={l.id} radio checked={td.listId === l.id} onSelect={() => { if (l.id !== td.listId) save({ listId: l.id }); close(); }} icon={<span className="dot tk-list-dot" style={{ color: l.color ?? "var(--muted)" }} aria-hidden />}>
                {l.name}
              </MenuItem>
            ))}
          </Prop>
        )}

        <Prop
          label={t("edit.owner")} disabled={done} testid="task-owner-pick"
          icon={owner.kind === "agent" ? <span className="tk-emoji" aria-hidden>{owner.agent.emoji}</span> : <Icon name={owner.kind === "vixi" ? "sparkle" : "user"} />}
          value={owner.kind === "agent" ? owner.agent.name : owner.kind === "vixi" ? t("owner.vixi") : t("owner.me")}
        >
          {(close) => (
            <>
              <MenuItem radio checked={owner.kind === "me"} icon={<Icon name="user" className="size-[18px]" />} onSelect={() => { if (owner.kind !== "me") save({ assignee: "me" }); close(); }} testid="task-owner-me">{t("owner.me")}</MenuItem>
              <MenuItem radio checked={owner.kind === "vixi"} icon={<Icon name="sparkle" className="size-[18px]" />} hint={t("owner.vixiHint")} onSelect={() => { if (owner.kind !== "vixi") save({ assignee: "vixi", agentId: null }); close(); }} testid="task-owner-vixi">{t("owner.vixi")}</MenuItem>
              {agents.length > 0 && <div className="menu-sep" role="separator" />}
              {agents.map((a) => (
                <MenuItem key={a.id} radio checked={owner.kind === "agent" && owner.agent.id === a.id} icon={<span className="tk-emoji" aria-hidden>{a.emoji}</span>}
                  hint={a.state === "paused" ? t("owner.paused") : a.role || undefined} onSelect={() => { if (td.agentId !== a.id) save({ assignee: "vixi", agentId: a.id }); close(); }} testid="task-owner-agent">
                  {a.name}
                </MenuItem>
              ))}
              {agents.length === 0 && (
                <>
                  <div className="menu-sep" role="separator" />
                  <Link href="/app/agents" role="menuitem" tabIndex={-1} className="menu-item"><Icon name="agent" />{t("owner.newAgent")}</Link>
                </>
              )}
            </>
          )}
        </Prop>
      </div>

      <div className="tk-foot">
        <button type="button" className="btn btn-danger-outline btn-sm tk-delete" onClick={() => void store.deleteTodo(td)} data-testid="task-delete"><Icon name="trash" className="size-3.5" />{t("edit.delete")}</button>
        <span className="tk-foot-end">
          {td.assignee === "vixi" && !done && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => save({ assignee: "me" })} data-testid="task-take-back">{t("ai.takeBack")}</button>
          )}
          {isAiActive(td) && (
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => { onClose(); onCheck(td, true); }} data-testid="task-mark-done"><Icon name="check" className="size-3.5" />{t("ai.markDone")}</button>
          )}
          <button type="button" className="icon-btn" onClick={onClose} aria-label={t("edit.close")} title={t("edit.close")} data-testid="task-close"><Icon name="up" /></button>
        </span>
      </div>
    </div>
  );
}
