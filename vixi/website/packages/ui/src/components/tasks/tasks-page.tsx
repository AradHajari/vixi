"use client";
// Tasks: the person's whole list on its own page (docs/AGENTS.md §1). Four views (Today, Upcoming, All, Done), the
// person's lists as a filter, one field to add in plain words, what Vixi suggests, and the same rows the Today panel in
// Calendar shows: every row opens in place to edit everything, including who owns it (me, Vixi or an agent).
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { TodoDto, TodoListDto } from "@hermes/client";
import { taskGroups, todaySections, type TaskGroup, type TaskView } from "../../lib/time-store";
import { errorMessage } from "../../lib/hermes";
import { Empty, ErrorBox, Modal, Spinner } from "../ui";
import { Icon } from "../app/icons";
import { Page, PageHeader } from "../app/page-kit";
import { useApp } from "../app/app-root";
import { MenuItem, MenuPopover } from "../app/chat/permission-menu";
import { useLocale, useT } from "../i18n/provider";
import { addDays, dayKey, fmtShortDay, fromDayKey } from "../calendar/dates";
import { AllDone, DoneFold, QuickAdd, TASKS_VIEW_PREF as VIEW_PREF, TaskSection, TaskSkeleton, readCelebrate, useAllDone, useTasks } from "./task-list";
import { TaskScopeProvider, fmtTaskDay, useTaskScope } from "./task-parts";
import { SuggestionStrip } from "./suggestions";
import "./tasks.css";

const VIEWS: TaskView[] = ["today", "upcoming", "all", "done"];
/** The list picked in the filter (per device, like the view). */
const LIST_PREF = "tavix:tasks:list";
const readView = (): TaskView => { try { const v = localStorage.getItem(VIEW_PREF) as TaskView | null; return v && VIEWS.includes(v) ? v : "today"; } catch { return "today"; } };
const EMPTY_ICON: Record<TaskView, string> = { today: "check-circle", upcoming: "calendar", all: "inbox", done: "check" };
/** Done is about what is finished: the suggestions (changes to open tasks) wait on the other views. */
const NONE: never[] = [];
function fmtMonthDay(d: Date, locale: string): string {
  try { return new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }).format(d); } catch { return d.toDateString(); }
}

export function TasksPage() {
  const t = useT("app.tasks");
  const tu = useT("app.ui");
  const { toast } = useApp();
  const locale = useLocale();
  const tasks = useTasks();
  const { store, state, held, byId, today, scope } = tasks;
  const [view, setViewState] = useState<TaskView>(readView);
  const setView = (v: TaskView) => { setViewState(v); tasks.setOpenId(null); try { localStorage.setItem(VIEW_PREF, v); } catch { /* ignore */ } };
  const [listId, setListIdState] = useState<string | null>(() => { try { return localStorage.getItem(LIST_PREF); } catch { return null; } });
  const setListId = (id: string | null) => { setListIdState(id); try { if (id) localStorage.setItem(LIST_PREF, id); else localStorage.removeItem(LIST_PREF); } catch { /* ignore */ } };
  const [error, setError] = useState<string | null>(null);
  const [doneReady, setDoneReady] = useState(store.doneLoaded);

  const load = useCallback(() => {
    setError(null);
    void store.loadTodos().catch((e) => setError(errorMessage(e)));
    void store.loadSuggestions().catch(() => undefined);
  }, [store]);
  useEffect(load, [load]);
  useEffect(() => {
    if (view !== "done" || doneReady) return;
    let live = true;
    void store.loadDone().then(() => { if (live) setDoneReady(true); }, () => { if (live) setDoneReady(true); });
    return () => { live = false; };
  }, [view, doneReady, store]);

  const lists = useMemo(() => state.lists.filter((l) => l.visible !== false), [state.lists]);
  // A task typed with another day or list ("Call the bank tomorrow" on Today) lands out of sight: say where, and offer the way there.
  const onAdded = (made: TodoDto) => {
    if (taskGroups([made], view, today, filter).length) return;
    const to = (["today", "upcoming", "all"] as TaskView[]).find((v) => taskGroups([made], v, today, null).length);
    const list = filter && made.listId !== filter ? state.lists.find((l) => l.id === made.listId) : undefined;
    const name = to && to !== view ? t(`views.${to}`) : list?.name;
    if (!name) return;
    toast(t("add.elsewhere", { name }), "success", { ms: 6000, key: "task-added", action: { label: tu("show"), onClick: () => { if (to && to !== view) setView(to); if (filter && made.listId !== filter) setListId(null); } } });
  };
  // A list that went away (hidden or removed on another device) must not keep filtering.
  const picked = lists.find((l) => l.id === listId) ?? null;
  const filter = picked?.id ?? null;
  const groups = useMemo(() => taskGroups(held, view, today, filter), [held, view, today, filter]);
  const doneToday = useMemo(() => (view === "today" ? todaySections(held, today, filter).done : []), [held, view, today, filter]);
  const counts = useMemo(() => {
    const open = held.filter((x) => !x.doneAt && !x.parentId);
    return { open: open.length, ai: open.filter((x) => x.assignee === "vixi").length };
  }, [held]);
  const openToday = useMemo(() => groups.filter((g) => g.kind === "overdue" || g.kind === "today").reduce((n, g) => n + g.items.length, 0), [groups]);
  // The "all done" moment (Today only): the burst and its line first, then the calm empty state takes its place.
  const party = useAllDone(view === "today" ? openToday : -1, doneToday.length, tasks.userChecked);
  const [fresh, setFresh] = useState(false);
  useEffect(() => {
    if (!party) return;
    setFresh(true);
    const i = setTimeout(() => setFresh(false), 2600);
    return () => clearTimeout(i);
  }, [party]);
  const moment = fresh && view === "today" && readCelebrate();

  // Upcoming days: a word while it is close ("Tomorrow · Thu, Dec 3", "Saturday · Dec 5"), then the date ("Fri, Dec 11").
  const soon = (day: string) => day <= dayKey(addDays(fromDayKey(today), 6));
  const title = (g: TaskGroup): string => (g.kind !== "day" || !g.day ? t(`sections.${g.kind}`) : soon(g.day) ? fmtTaskDay(g.day, today, locale, t) : fmtShortDay(fromDayKey(g.day), locale));
  const dayAside = (g: TaskGroup) => {
    if (g.kind !== "day" || !g.day || !soon(g.day)) return undefined;
    const d = fromDayKey(g.day);
    const tomorrow = g.day === dayKey(addDays(fromDayKey(today), 1));
    return <span className="tk-day-date">{tomorrow ? fmtShortDay(d, locale) : fmtMonthDay(d, locale)}</span>;
  };
  const loading = !state.todosLoaded || (view === "done" && !doneReady);
  const empty = !groups.length;
  const cleared = view === "today" && doneToday.length > 0;
  const lead = !state.todosLoaded ? undefined
    : counts.ai ? t("lead.withAi", { count: counts.open, ai: counts.ai }) : t("lead.open", { count: counts.open });

  return (
    <Page>
      <TaskScopeProvider value={scope}>
        <div className="tk-page" data-testid="tasks-page">
          <PageHeader title={t("title")} description={lead} />

          <div className="tk-toolbar">
            <ViewSeg value={view} onChange={setView} label={t("views.label")} options={VIEWS.map((v) => ({ value: v, label: t(`views.${v}`) }))} />
            <ListMenu lists={lists} picked={picked} onPick={setListId} />
          </div>

          {lists.length > 1 && (
            <div className="tk-listbar">
              <div className="tk-lists" role="radiogroup" aria-label={t("lists.label")}>
                <button type="button" role="radio" aria-checked={!picked} className="chip chip-filter" onClick={() => setListId(null)} data-testid="task-list-all">{t("lists.all")}</button>
                {lists.map((l) => (
                  <button key={l.id} type="button" role="radio" aria-checked={picked?.id === l.id} className="chip chip-filter" onClick={() => setListId(l.id)} title={l.isDefault ? t("lists.isDefault") : undefined} data-testid="task-list-chip">
                    <span className="dot" style={{ color: l.color ?? "var(--muted)" }} aria-hidden />{l.name}
                  </button>
                ))}
              </div>
            </div>
          )}

          {view !== "done" && (
            <QuickAdd
              tasks={tasks} placeholder={t(`add.${view}`)} label={t("add.label")} onAdded={onAdded}
              defaults={{ plannedFor: view === "today" ? today : view === "upcoming" ? dayKey(addDays(fromDayKey(today), 1)) : null, listId: filter }}
            />
          )}

          <SuggestionStrip store={store} suggestions={view === "done" ? NONE : state.suggestions} byId={byId} lists={state.lists} today={today} />

          <div className="tk-rows" data-testid="tasks-list">
            {loading ? (
              error ? <div className="tk-quiet"><ErrorBox onRetry={load} retryLabel={t("retry")}><b className="font-medium">{t("loadError")}</b> {error}</ErrorBox></div>
                : <TaskSkeleton rows={5} label={t("loading")} />
            ) : (
              <>
                {moment && <AllDone key={party} text={t("allDone")} />}
                {empty && !moment && (
                  <div className="vx-fade" role="status" data-testid="tasks-empty">
                    {cleared
                      ? <Empty icon={<Icon name="check-circle" className="size-6" strokeWidth={1.6} />} title={t("empty.cleared.title")}>{t("empty.cleared.body", { count: doneToday.length })}</Empty>
                      : <Empty icon={<Icon name={EMPTY_ICON[view]} className="size-6" strokeWidth={1.6} />} title={t(`empty.${view}.title`)}>{picked ? t("empty.inList", { list: picked.name }) : t(`empty.${view}.body`)}</Empty>}
                  </div>
                )}
                {groups.map((g) => (
                  <TaskSection
                    key={g.key} id={g.key.replace(/[^a-z0-9]/gi, "-")} title={title(g)} items={g.items} tasks={tasks} aside={dayAside(g)}
                    canReorder={g.kind === "overdue" || g.kind === "today" || g.kind === "anytime" || g.kind === "day"}
                    showDay={g.kind === "upcoming" || g.kind === "vixi" || g.kind === "anytime"}
                  />
                ))}
                <DoneFold title={t("sections.doneToday")} items={doneToday} tasks={tasks} />
              </>
            )}
          </div>
        </div>
      </TaskScopeProvider>
    </Page>
  );
}

/** The four views as one segmented control (arrow keys move between them). */
function ViewSeg({ value, onChange, options, label }: { value: TaskView; onChange: (v: TaskView) => void; options: Array<{ value: TaskView; label: string }>; label: string }) {
  const i = Math.max(0, options.findIndex((o) => o.value === value));
  const onKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const rtl = getComputedStyle(e.currentTarget).direction === "rtl";
    const d = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : e.key === "ArrowRight" ? (rtl ? -1 : 1) : e.key === "ArrowLeft" ? (rtl ? 1 : -1) : 0;
    if (!d) return;
    e.preventDefault();
    const next = (i + d + options.length) % options.length;
    onChange(options[next]!.value);
    e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')[next]?.focus();
  };
  return (
    <div role="radiogroup" aria-label={label} className="seg tk-views" style={{ ["--n" as string]: options.length, ["--i" as string]: i }} onKeyDown={onKey}>
      <span className="seg-thumb" aria-hidden />
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={o.value === value} tabIndex={o.value === value ? 0 : -1} className="seg-opt" onClick={() => onChange(o.value)} data-testid={`tasks-view-${o.value}`}>{o.label}</button>
      ))}
    </div>
  );
}

/** List actions behind one quiet button: make a list, and for the list that is picked, rename it or make it the default. */
function ListMenu({ lists, picked, onPick }: { lists: TodoListDto[]; picked: TodoListDto | null; onPick: (id: string | null) => void }) {
  const t = useT("app.tasks");
  const { store } = useTaskScope();
  const [open, setOpen] = useState(false);
  const [dialog, setDialog] = useState<null | { mode: "new" } | { mode: "rename"; list: TodoListDto }>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const formId = useId();
  const close = useCallback((o?: { refocus?: boolean }) => { setOpen(false); if (o?.refocus) btn.current?.focus(); }, []);
  const ask = (d: NonNullable<typeof dialog>) => { setOpen(false); setName(d.mode === "rename" ? d.list.name : ""); setDialog(d); };
  const clean = name.trim();
  const taken = !!clean && lists.some((l) => l.name.toLowerCase() === clean.toLowerCase() && !(dialog?.mode === "rename" && l.id === dialog.list.id));
  const save = async () => {
    if (!dialog || !clean || taken || busy) return;
    setBusy(true);
    try {
      if (dialog.mode === "new") { const made = await store.createList(clean); if (made) onPick(made.id); }
      else if (clean !== dialog.list.name) await store.updateList(dialog.list, { name: clean });
      setDialog(null);
    } finally { setBusy(false); }
  };
  return (
    <div ref={root} className="relative">
      <button ref={btn} type="button" className="icon-btn" aria-haspopup="menu" aria-expanded={open} aria-label={t("lists.options")} title={t("lists.options")} onClick={() => setOpen((o) => !o)} data-testid="task-list-menu"><Icon name="more" /></button>
      <MenuPopover open={open} onClose={close} anchor={root} label={t("lists.options")} align="end" className="tk-list-menu">
        <MenuItem icon={<Icon name="plus" className="size-[18px]" />} onSelect={() => ask({ mode: "new" })} testid="task-list-new">{t("lists.new")}</MenuItem>
        {picked && (
          <>
            <div className="menu-sep" role="separator" />
            <MenuItem icon={<Icon name="edit" className="size-[18px]" />} onSelect={() => ask({ mode: "rename", list: picked })} testid="task-list-rename">{t("lists.rename", { name: picked.name })}</MenuItem>
            {picked.isDefault
              ? <button type="button" role="menuitem" aria-disabled="true" tabIndex={-1} className="menu-item"><Icon name="check" />{t("lists.isDefault")}</button>
              : <MenuItem icon={<Icon name="inbox" className="size-[18px]" />} hint={t("lists.defaultHint")} onSelect={() => { setOpen(false); void store.updateList(picked, { isDefault: true }); }} testid="task-list-default">{t("lists.makeDefault")}</MenuItem>}
          </>
        )}
      </MenuPopover>
      <Modal
        open={!!dialog} onClose={() => setDialog(null)} size="sm" title={dialog?.mode === "rename" ? t("lists.renameTitle") : t("lists.newTitle")}
        footer={<>
          <button type="button" className="btn btn-ghost" onClick={() => setDialog(null)}>{t("cancel")}</button>
          <button type="submit" form={formId} className="btn btn-primary" disabled={!clean || taken || busy} data-testid="task-list-save">{busy && <Spinner />}{dialog?.mode === "rename" ? t("save") : t("lists.create")}</button>
        </>}
      >
        <form id={formId} onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <label className="sr-only" htmlFor={`${formId}-name`}>{t("lists.name")}</label>
          <input id={`${formId}-name`} data-autofocus className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder={t("lists.namePlaceholder")} maxLength={120} autoComplete="off" enterKeyHint="done" aria-invalid={taken || undefined} data-testid="task-list-name" />
          {taken && <p className="mt-2 text-[length:var(--fs-13)] text-danger-text" role="status">{t("lists.taken")}</p>}
        </form>
      </Modal>
    </div>
  );
}
