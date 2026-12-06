"use client";
// One agent's page (/app/agents/:id): who it is and what it is doing, a field to give it work, then Activity (its
// wake-ups, live), Tasks, Routines, Memory and Settings. docs/AGENTS.md §6.
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { AgentActivityDto, AutomationDto, UserAgentDto } from "@hermes/client";
import { AGENT_MEMORY_MAX } from "@hermes/client";
import { describeTrigger } from "@hermes/client";
import { isLiveRun } from "@hermes/protocol";
import Link, { useRouter, useSearchParams } from "../../platform/router";
import { askConfirm } from "../../lib/confirm";
import { errorMessage } from "../../lib/hermes";
import { useLocale, useT } from "../i18n/provider";
import { cx, Empty, ErrorBox, Skeleton, Spinner } from "../ui";
import { useApp } from "../app/app-root";
import { BackLink, Page } from "../app/page-kit";
import { Icon } from "../app/icons";
import { MenuPopover } from "../app/chat/permission-menu";
import { useTime } from "../calendar/use-time";
import { fmtDateTime, fmtShortDay, fmtTime, isSameDay, relativeFromNow } from "../calendar/dates";
import { NextRun, StatusBadge } from "../automations/automations-page";
import { statusTone } from "../automations/model";
import { AgentTasks } from "../tasks/task-list";
import { AgentAvatar, AgentNote, AgentStatusPill, AgentUpgrade, Glyph, NextWakeText, RunsToday, agentError, useNow } from "./agent-parts";
import { AgentFields, useAgentDraft } from "./agent-form";
import { focusInvalid } from "../automations/trigger-editor";
import { checkinKey, draftOf, limitsFor, money, patchOf, WAKE_ICON } from "./model";
import { useAgents, type AgentsStore } from "./use-agents";

const TABS = ["activity", "tasks", "routines", "memory", "settings"] as const;
type Tab = (typeof TABS)[number];

/** Pause and Resume, shared by the roster cards and the agent page. Pausing an agent that is working asks first: it stops that work. */
export function usePauseResume(store: AgentsStore) {
  const t = useT("app.agents");
  const { client, toast } = useApp();
  const [busy, setBusy] = useState<string | null>(null);
  const run = async (a: UserAgentDto, pause: boolean) => {
    if (pause && a.status === "working" && !(await askConfirm({ title: t("pauseTitle", { name: a.name }), body: t("pauseBody", { what: a.liveRun?.title ?? "" }), confirmLabel: t("pause") }))) return;
    setBusy(a.id);
    try {
      store.upsert(await (pause ? client.agents.pause(a.id) : client.agents.resume(a.id)));
      toast(t(pause ? "paused" : "resumed", { name: a.name }), "success");
    } catch (e) { toast(errorMessage(e), "error"); }
    finally { setBusy(null); }
  };
  return { busy, pause: (a: UserAgentDto) => run(a, true), resume: (a: UserAgentDto) => run(a, false) };
}

export function AgentPage({ id }: { id: string }) {
  const t = useT("app.agents");
  const { client } = useApp();
  const { byId, store, loaded, error } = useAgents();
  const agent = byId(id);
  const [gone, setGone] = useState(false);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  // Not in the list (a deep link before the list has it, or it was deleted): ask for this one.
  useEffect(() => {
    if (!loaded || agent) return;
    let live = true;
    client.agents.get(id).then((a) => { if (live) store.upsert(a); }, (e: unknown) => {
      if (!live) return;
      if ((e as { status?: number } | null)?.status === 404) setGone(true); else setLoadErr(errorMessage(e));
    });
    return () => { live = false; };
  }, [loaded, agent, client, id, store]);

  if (agent) return <LoadedAgent a={agent} store={store} />;
  const back = <div className="page-head-back ag-back-only"><BackLink href="/app/agents">{t("title")}</BackLink></div>;
  if (gone) {
    return (
      <Page>
        {back}
        <div className="card vx-fade" data-testid="agent-gone">
          <Empty icon={<Icon name="agent" className="size-6" strokeWidth={1.6} />} title={t("goneTitle")} action={<Link href="/app/agents" className="btn btn-secondary">{t("goneAction")}</Link>}>{t("goneBody")}</Empty>
        </div>
      </Page>
    );
  }
  const failed = loadErr ?? (loaded && error ? error : null);
  return (
    <Page>
      {back}
      {failed ? <ErrorBox onRetry={() => { setLoadErr(null); void store.load(true); }} retryLabel={t("retry")}><b className="font-medium">{t("loadOneError")}.</b> {failed}</ErrorBox> : <PageSkeleton label={t("loading")} />}
    </Page>
  );
}

/** The loading twin of the page: header, summary and the first rows, same heights, so the page does not move when it arrives. */
function PageSkeleton({ label }: { label: string }) {
  return (
    <div aria-busy="true" aria-label={label} data-testid="agent-loading">
      <div className="ag-head-id ag-skel-head" aria-hidden><Skeleton className="size-14 shrink-0 rounded-[16px]" /><div className="flex-1 space-y-3"><Skeleton className="h-7 w-40 max-w-full" /><Skeleton className="h-4 w-72 max-w-full" /></div></div>
      <Skeleton className="h-[132px] w-full rounded-[16px]" />
      <Skeleton className="mt-4 h-[96px] w-full rounded-[24px]" />
      <Skeleton className="mt-8 h-9 w-full" />
      <Skeleton className="mt-4 h-[180px] w-full rounded-[16px]" />
    </div>
  );
}

function LoadedAgent({ a, store }: { a: UserAgentDto; store: AgentsStore }) {
  const t = useT("app.agents");
  const router = useRouter();
  const sp = useSearchParams();
  const { client, toast } = useApp();
  const pr = usePauseResume(store);
  const now = useNow();
  const locale = useLocale();
  const [busy, setBusy] = useState<null | "wake" | "stop" | "delete">(null);
  const want = sp.get("tab") as Tab | null;
  const tab: Tab = want && TABS.includes(want) ? want : "activity";
  const [seen, setSeen] = useState<Set<Tab>>(() => new Set([tab]));
  const setTab = (k: Tab) => {
    setSeen((s) => (s.has(k) ? s : new Set(s).add(k)));
    router.replace(`/app/agents/${encodeURIComponent(a.id)}${k === "activity" ? "" : `?tab=${k}`}`, { scroll: false });
  };
  useEffect(() => { setSeen((s) => (s.has(tab) ? s : new Set(s).add(tab))); }, [tab]);

  const paused = a.state === "paused";
  const working = a.status === "working";
  const wake = async () => {
    setBusy("wake");
    try { await client.agents.wake(a.id); toast(t("woken", { name: a.name }), "success"); store.refreshSoon(150); }
    catch (e) { toast(errorMessage(e), "error"); }
    finally { setBusy(null); }
  };
  const stop = async () => {
    setBusy("stop");
    try { const r = await client.agents.stop(a.id); toast(r.cancelled ? t("stopped", { name: a.name }) : t("nothingToStop"), r.cancelled ? "success" : "info"); store.refreshSoon(150); }
    catch (e) { toast(errorMessage(e), "error"); }
    finally { setBusy(null); }
  };
  const remove = async () => {
    if (!(await askConfirm({ title: t("deleteTitle", { name: a.name }), body: t("deleteBody", { routines: a.routines, tasks: a.openTasks }), confirmLabel: t("delete"), danger: true }))) return;
    setBusy("delete");
    try {
      await client.agents.remove(a.id);
      toast(t("deleted", { name: a.name }), "success");
      router.push("/app/agents");
      store.remove(a.id);
    } catch (e) { toast(errorMessage(e), "error"); setBusy(null); }
  };
  const acting = !!busy || pr.busy === a.id;

  return (
    <Page>
      <header className="page-head ag-head" data-testid="agent-head">
        <div className="page-head-text">
          <div className="page-head-back"><BackLink href="/app/agents">{t("title")}</BackLink></div>
          <div className="ag-head-id">
            <AgentAvatar emoji={a.emoji} size="lg" />
            <div className="min-w-0 flex-1">
              <div className="ag-head-name"><h1 className="page-title">{a.name}</h1><AgentStatusPill status={a.status} /></div>
              {a.role && <p className="page-lead">{a.role}</p>}
            </div>
          </div>
        </div>
        <div className="page-head-actions">
          {/* One slot: Stop while it works, Wake now while it rests (the header keeps its shape as the status changes). */}
          {working ? (
            <button type="button" className="btn btn-secondary" disabled={acting} onClick={() => void stop()} title={t("stopHint")} data-testid="agent-stop">
              {busy === "stop" ? <Spinner /> : <Icon name="stop" className="size-4" />}{t("stop")}
            </button>
          ) : !paused && (
            <button type="button" className="btn btn-secondary" disabled={acting} title={t("wakeHint")} onClick={() => void wake()} data-testid="agent-wake">
              {busy === "wake" ? <Spinner /> : <Icon name="bolt" className="size-4" />}{t("wake")}
            </button>
          )}
          <button type="button" className="btn btn-secondary" disabled={acting} onClick={() => void (paused ? pr.resume(a) : pr.pause(a))} data-testid="agent-pause">
            {pr.busy === a.id ? <Spinner /> : <Glyph name={paused ? "play" : "pause"} className="size-4" />}{t(paused ? "resume" : "pause")}
          </button>
          <MoreMenu onDelete={() => void remove()} disabled={acting} />
        </div>
      </header>

      <div className="ag-notes">
        {paused && <AgentNote testid="agent-paused-note" icon={<Glyph name="pause" />}>{t("pausedNote", { name: a.name })}</AgentNote>}
        {a.needsYou && !paused && (
          <AgentNote testid="agent-needs-note" tone="warn" icon={<Icon name="bell" />}
            action={a.needsYou.sessionId ? <Link href={`/app?s=${encodeURIComponent(a.needsYou.sessionId)}`} className="btn btn-secondary btn-sm">{t("openChat")}</Link> : undefined}>
            <b className="font-medium">{t("needsNote", { name: a.name })}</b> {a.needsYou.question}
          </AgentNote>
        )}
        {a.capReached && !paused && (
          <AgentNote testid="agent-cap-note" tone="warn" icon={<Icon name="alert" />} action={<button type="button" className="btn btn-secondary btn-sm" onClick={() => setTab("settings")}>{t("capAction")}</button>}>
            {t("capNote", { name: a.name, limit: a.dailyRuns })}
          </AgentNote>
        )}
      </div>

      <div className="group ag-summary" data-testid="agent-summary">
        <div className="group-row ag-now" data-live={working || undefined}>
          <span className={cx("tile", working && "ag-now-live")} aria-hidden><Icon name={working && a.liveRun ? WAKE_ICON[a.liveRun.kind] : "clock"} strokeWidth={1.7} /></span>
          <div key={working ? a.liveRun?.runId ?? "live" : "rest"} className="min-w-0 flex-1 vx-fade">
            {working && a.liveRun ? (
              <>
                <p className="group-title ag-clamp">{t("workingOn", { what: a.liveRun.title })}</p>
                <p className="group-detail">{t(`kind.${a.liveRun.kind}`)} · {t("started", { when: relativeFromNow(Date.parse(a.liveRun.startedAt), now, locale) })}</p>
              </>
            ) : a.lastSummary ? (
              <>
                <p className="group-title ag-clamp">{a.lastSummary}</p>
                <p className="group-detail">{a.lastActiveAt ? t("lastActive", { when: relativeFromNow(Date.parse(a.lastActiveAt), now, locale) }) : t("lastActiveNever")}</p>
              </>
            ) : (
              <>
                <p className="group-title">{t("neverTitle")}</p>
                <p className="group-detail">{t("neverBody", { name: a.name })}</p>
              </>
            )}
          </div>
          {working && a.liveRun?.sessionId && <Link href={`/app?s=${encodeURIComponent(a.liveRun.sessionId)}`} className="btn btn-ghost btn-sm ag-now-open">{t("openChat")}</Link>}
        </div>
        <dl className="group-row ag-facts">
          <div><dt>{t("fact.next")}</dt><dd><NextWakeText a={a} now={now} /></dd></div>
          <div><dt>{t("fact.checkin")}</dt><dd>{t(`checkin.${checkinKey(a.checkinMin)}`)}</dd></div>
          <div><dt>{t("fact.tasks")}</dt><dd>{t("tasksOpen", { count: a.openTasks })}</dd></div>
          <div><dt>{t("fact.today")}</dt><dd><RunsToday a={a} label /></dd></div>
        </dl>
      </div>

      <Composer a={a} onTasks={() => setTab("tasks")} />

      <div role="tablist" aria-label={t("tabsLabel")} className="seg ag-tabs" style={{ ["--n" as string]: TABS.length, ["--i" as string]: TABS.indexOf(tab) }}
        onKeyDown={(e: KeyboardEvent<HTMLDivElement>) => {
          const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
          if (!d) return;
          e.preventDefault();
          const next = TABS[(TABS.indexOf(tab) + d + TABS.length) % TABS.length]!;
          setTab(next);
          e.currentTarget.querySelector<HTMLElement>(`[data-tab="${next}"]`)?.focus();
        }}>
        <span className="seg-thumb" aria-hidden />
        {TABS.map((k) => (
          <button key={k} type="button" role="tab" id={`ag-tab-${k}`} data-tab={k} aria-selected={tab === k} aria-controls={`ag-panel-${k}`} tabIndex={tab === k ? 0 : -1} className="seg-opt" onClick={() => setTab(k)} data-testid={`agent-tab-${k}`}>
            <span className="seg-label">{t(`tab.${k}`)}</span>
            {k === "tasks" && a.openTasks > 0 && <span className="ag-tab-count">{a.openTasks}</span>}
            {k === "routines" && a.routines > 0 && <span className="ag-tab-count">{a.routines}</span>}
          </button>
        ))}
      </div>

      {TABS.filter((k) => seen.has(k)).map((k) => (
        <div key={k} role="tabpanel" id={`ag-panel-${k}`} aria-labelledby={`ag-tab-${k}`} hidden={tab !== k} className="ag-panel vx-fade" data-testid={`agent-panel-${k}`}>
          {k === "activity" && <AgentActivity a={a} />}
          {k === "tasks" && <AgentTasks agentId={a.id} />}
          {k === "routines" && <AgentRoutines a={a} />}
          {k === "memory" && <AgentMemory a={a} store={store} />}
          {k === "settings" && <AgentSettings a={a} store={store} />}
        </div>
      ))}
    </Page>
  );
}

function MoreMenu({ onDelete, disabled }: { onDelete: () => void; disabled?: boolean }) {
  const t = useT("app.agents");
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const close = useMemo(() => (o?: { refocus?: boolean }) => { setOpen(false); if (o?.refocus) btn.current?.focus(); }, []);
  return (
    <div ref={root} className="relative">
      <button ref={btn} type="button" className="icon-btn icon-btn-lg hit" aria-haspopup="menu" aria-expanded={open} aria-label={t("more")} title={t("more")} disabled={disabled} onClick={() => setOpen((o) => !o)} data-testid="agent-more">
        <Icon name="more" />
      </button>
      <MenuPopover open={open} onClose={close} anchor={root} label={t("more")} align="end" className="auto-menu">
        <button type="button" role="menuitem" tabIndex={-1} className="menu-item menu-item-danger" onClick={() => { setOpen(false); onDelete(); }} data-testid="agent-delete"><Icon name="trash" />{t("deleteAgent")}</button>
      </MenuPopover>
    </div>
  );
}

/** "Give <name> something to do": Enter adds a task the agent owns; "Just tell it" sends the words as a message instead. */
function Composer({ a, onTasks }: { a: UserAgentDto; onTasks: () => void }) {
  const t = useT("app.agents");
  const { client, toast } = useApp();
  const { store: agents } = useAgents();
  const { store } = useTime();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState<null | "task" | "tell">(null);
  const ta = useRef<HTMLTextAreaElement>(null);
  const paused = a.state === "paused";
  const value = text.trim();
  // The field grows with what is typed, up to five lines.
  useEffect(() => { const el = ta.current; if (!el) return; el.style.height = "auto"; el.style.height = `${Math.min(el.scrollHeight, 132)}px`; }, [text]);
  const addTask = async () => {
    if (!value || busy) return;
    setBusy("task");
    const todo = await store.addTodo({ title: value.slice(0, 500), agentId: a.id });
    setBusy(null);
    if (!todo) return; // the store already said why
    setText("");
    agents.refreshSoon(300);
    toast(t(paused ? "taskAddedPaused" : "taskAdded", { name: a.name }), "success", { action: { label: t("seeTasks"), onClick: onTasks } });
  };
  const tell = async () => {
    if (!value || busy) return;
    setBusy("tell");
    try { await client.agents.wake(a.id, value); setText(""); toast(t("told", { name: a.name }), "success"); agents.refreshSoon(150); }
    catch (e) { toast(errorMessage(e), "error"); }
    finally { setBusy(null); }
  };
  return (
    <form className="cmp-card ag-composer" onSubmit={(e) => { e.preventDefault(); void addTask(); }} onClick={(e) => { if (e.target === e.currentTarget) ta.current?.focus(); }} data-testid="agent-composer">
      <textarea ref={ta} rows={1} className="ag-composer-ta" value={text} maxLength={8000} placeholder={t("composerPlaceholder", { name: a.name })} aria-label={t("composerPlaceholder", { name: a.name })}
        onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void addTask(); } }} />
      <div className="ag-composer-bar">
        <p className="ag-composer-hint">{t(paused ? "composerHintPaused" : a.capReached ? "composerHintCapped" : "composerHint", { name: a.name })}</p>
        <button type="button" className="btn btn-ghost btn-sm" disabled={!value || !!busy || paused} title={paused ? t("tellPaused", { name: a.name }) : t("tellHint", { name: a.name })} onClick={() => void tell()} data-testid="agent-tell">
          {busy === "tell" ? <Spinner /> : <Icon name="chat" className="size-3.5" />}{t("tell")}
        </button>
        <button type="submit" className="btn btn-primary btn-sm" disabled={!value || !!busy} data-testid="agent-add-task">{busy === "task" && <Spinner />}{t("addTask")}</button>
      </div>
    </form>
  );
}

// ───────────────────────────── Activity ─────────────────────────────

const DOT = { ok: "var(--success)", warn: "var(--warn)", bad: "var(--danger)", live: "var(--accent)", quiet: "var(--faint)", none: "var(--faint)" } as const;
const PAGE = 12;

function took(ms: number, locale: string): string {
  const [n, unit] = ms < 90_000 ? [Math.max(1, Math.round(ms / 1000)), "second"] as const : [Math.round(ms / 60_000), "minute"] as const;
  try { return new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "short" }).format(n); } catch { return `${n} ${unit === "second" ? "s" : "min"}`; }
}

/** The agent's wake-ups, newest first, as the automations run history draws them: a hairline with one dot per wake-up. Live. */
function AgentActivity({ a }: { a: UserAgentDto }) {
  const t = useT("app.agents");
  const { client, toast, onEvent } = useApp();
  const [rows, setRows] = useState<AgentActivityDto[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [stopping, setStopping] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  // A wake-up that is still going opens by itself (once), so Stop is in reach without hunting for it.
  const opened = useRef(new Set<string>());
  const load = useMemo(() => () => client.agents.activity(a.id).then((r) => {
    setRows(r); setErr(null);
    const live = r.find((x) => isLiveRun(x.status) && !opened.current.has(x.id));
    if (live) { opened.current.add(live.id); setOpenId(live.id); }
  }, (e) => setErr(errorMessage(e))), [client, a.id]);
  useEffect(() => { void load(); }, [load]);
  // Its runs change (`automation.run` with this agent) or its summary does (`agent.changed`): one refetch per burst.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const soon = () => { if (timer) clearTimeout(timer); timer = setTimeout(() => { timer = null; void load(); }, 250); };
    const offs = [
      onEvent("automation.run", (b) => { if ((b as { agentId?: string | null } | null)?.agentId === a.id) soon(); }),
      onEvent("agent.changed", (b) => { if ((b as { id?: string } | null)?.id === a.id) soon(); }),
    ];
    return () => { offs.forEach((o) => o()); if (timer) clearTimeout(timer); };
  }, [onEvent, a.id, load]);
  const stop = async (r: AgentActivityDto) => {
    setStopping(r.id);
    try {
      const out = await client.time.cancelAutomationRun(r.automationId, r.id);
      setRows((rs) => rs?.map((x) => (x.id === out.id ? { ...x, ...out } : x)) ?? rs);
      toast(out.status === "cancelled" ? t("stopped", { name: a.name }) : t("alreadyDone"), out.status === "cancelled" ? "success" : "info");
    } catch (e) { toast(errorMessage(e), "error"); }
    finally { setStopping(null); }
  };
  if (err && !rows) return <ErrorBox onRetry={() => void load()} retryLabel={t("retry")}>{err}</ErrorBox>;
  if (!rows) return <RowsSkeleton rows={3} label={t("loading")} />;
  if (!rows.length) return <div className="card vx-fade"><Empty icon={<Icon name="clock" className="size-6" strokeWidth={1.6} />} title={t("activityEmpty")}>{t("activityEmptyBody", { name: a.name })}</Empty></div>;
  const shown = all ? rows : rows.slice(0, PAGE);
  return (
    <>
      <ol className="card auto-tl" aria-label={t("tab.activity")} data-testid="agent-activity">
        {shown.map((r) => <ActivityItem key={r.id} r={r} open={openId === r.id} onToggle={() => setOpenId((o) => (o === r.id ? null : r.id))} onStop={() => void stop(r)} stopping={stopping === r.id} />)}
      </ol>
      {!all && rows.length > PAGE && <button type="button" className="btn btn-ghost btn-sm ag-more" onClick={() => setAll(true)}>{t("showMore", { count: rows.length - PAGE })}</button>}
    </>
  );
}

function ActivityItem({ r, open, onToggle, onStop, stopping }: { r: AgentActivityDto; open: boolean; onToggle: () => void; onStop: () => void; stopping: boolean }) {
  const t = useT("app.agents");
  const ts = useT("app.time.automations.status");
  const td = useT("app.time.automations.runDetails");
  const locale = useLocale();
  const uid = useId();
  const at = r.firedAt ?? r.scheduledFor;
  const ms = at ? Date.parse(at) : NaN;
  // Today's rows show the time, older ones the day; the exact start is one tap away in the details.
  const whenText = Number.isFinite(ms) ? (isSameDay(ms, Date.now()) ? fmtTime(ms, locale) : fmtShortDay(ms, locale)) : "";
  const tone = statusTone(r.status);
  const live = isLiveRun(r.status);
  const dur = r.firedAt && r.finishedAt ? Date.parse(r.finishedAt) - Date.parse(r.firedAt) : 0;
  // Say each thing once: a check-in is already titled "Check-in", and a quiet run's summary often just repeats its status.
  const same = (a: string, b: string) => a.trim().replace(/[.!]+$/, "").toLowerCase() === b.trim().replace(/[.!]+$/, "").toLowerCase();
  const kind = t(`kind.${r.kind}`);
  const status = ts(r.status);
  const text = r.error ?? r.summary;
  const result = text && !same(text, status) ? text : null;
  return (
    <li className="auto-run ag-act" data-tone={tone} data-kind={r.kind} data-testid="agent-activity-row">
      <button type="button" className="auto-run-head" aria-expanded={open} aria-controls={`${uid}-d`} onClick={onToggle}>
        <span className={cx("auto-run-dot", live && "auto-live")} style={{ background: DOT[tone] }} aria-hidden />
        <span className="auto-run-main">
          <span className="auto-run-line"><span className="auto-run-status ag-act-title">{r.title}</span><span className="auto-run-time">{whenText}</span></span>
          <span className="ag-act-meta"><Icon name={WAKE_ICON[r.kind]} className="size-3.5" strokeWidth={1.8} />{!same(r.title, kind) && <>{kind}<span aria-hidden>·</span></>}<span key={r.status} className="ag-act-status vx-fade" data-tone={tone}>{status}</span></span>
          {result && <span className={cx("auto-run-sub", r.error && "text-danger-text")}>{result}</span>}
        </span>
        <Icon name="chevron-down" className="auto-chev-down size-4 shrink-0 text-faint-text" />
      </button>
      <div id={`${uid}-d`} className="vx-collapse" data-open={open}>
        <div inert={!open || undefined}>
          <div className="auto-run-more">
            <dl className="auto-run-facts">
              {r.firedAt && <div><dt>{td("started")}</dt><dd>{fmtDateTime(Date.parse(r.firedAt), locale)}</dd></div>}
              {!r.firedAt && r.scheduledFor && <div><dt>{td("planned")}</dt><dd>{fmtDateTime(Date.parse(r.scheduledFor), locale)}</dd></div>}
              {dur > 0 && <div><dt>{td("took")}</dt><dd>{took(dur, locale)}</dd></div>}
              {r.costCents != null && r.costCents > 0 && <div><dt>{td("cost")}</dt><dd>{money(r.costCents)}</dd></div>}
            </dl>
            <div className="auto-inline">
              {live && (
                <button type="button" className="btn btn-secondary btn-sm" disabled={stopping} onClick={onStop} aria-label={t("stopRun", { what: r.title })} data-testid="agent-activity-stop">
                  {stopping ? <Spinner /> : <Icon name="stop" className="size-3.5" />}{t("stop")}
                </button>
              )}
              {r.routineId && <Link href={`/app/automations/${encodeURIComponent(r.routineId)}`} className="btn btn-ghost btn-sm"><Icon name="refresh" className="size-3.5" />{t("openRoutine")}</Link>}
              {r.sessionId && <Link href={`/app?s=${encodeURIComponent(r.sessionId)}`} className="btn btn-secondary btn-sm" aria-label={t("openChatFor", { what: r.title })}><Icon name="chat" className="size-3.5" />{t("openChat")}</Link>}
            </div>
          </div>
        </div>
      </div>
    </li>
  );
}

function RowsSkeleton({ rows, label }: { rows: number; label: string }) {
  return (
    <div className="group" aria-busy="true" aria-label={label}>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="group-row auto-skel" aria-hidden>
          <Skeleton className="size-8 shrink-0" />
          <div className="flex-1 space-y-2"><Skeleton className="h-3.5 w-40 max-w-full" /><Skeleton className="h-3 w-64 max-w-full" /></div>
        </div>
      ))}
    </div>
  );
}

// ───────────────────────────── Routines ─────────────────────────────

/** Its routines: automations that wake this agent on a schedule or when something happens. */
function AgentRoutines({ a }: { a: UserAgentDto }) {
  const t = useT("app.agents");
  const { client, onEvent } = useApp();
  const [list, setList] = useState<AutomationDto[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  // The server narrows by agent; the filter keeps the list right against one that does not.
  const load = useMemo(() => () => client.time.automations({ agentId: a.id }).then((r) => { setList(r.filter((x) => x.agentId === a.id)); setErr(null); }, (e) => setErr(errorMessage(e))), [client, a.id]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    const offs = [onEvent("automation.changed", () => void load()), onEvent("automation.run", (b) => { if ((b as { agentId?: string | null } | null)?.agentId === a.id) void load(); })];
    return () => offs.forEach((o) => o());
  }, [onEvent, load, a.id]);
  const add = <Link href={`/app/automations/new?agent=${encodeURIComponent(a.id)}`} className="btn btn-secondary btn-sm" data-testid="agent-add-routine"><Icon name="plus" className="size-3.5" />{t("addRoutine")}</Link>;
  if (err && !list) return <ErrorBox onRetry={() => void load()} retryLabel={t("retry")}>{err}</ErrorBox>;
  if (!list) return <RowsSkeleton rows={2} label={t("loading")} />;
  if (!list.length) {
    return (
      <div className="card vx-fade" data-testid="agent-routines-empty">
        <Empty icon={<Icon name="refresh" className="size-6" strokeWidth={1.6} />} title={t("routinesEmpty")} action={add}>{t("routinesEmptyBody", { name: a.name })}</Empty>
      </div>
    );
  }
  return (
    <>
      <div className="ag-panel-head"><p className="ag-panel-lead">{t(a.state === "paused" ? "routinesLeadPaused" : "routinesLead", { name: a.name })}</p>{add}</div>
      <ul className="group vx-stagger" aria-label={t("tab.routines")} data-testid="agent-routines">
        {list.map((r) => (
          <li key={r.id} className="group-row auto-row" data-state={r.state} data-testid="agent-routine">
            <Link href={`/app/automations/${encodeURIComponent(r.id)}`} className="auto-row-main">
              <span className="tile" aria-hidden><Icon name={r.icon ?? "sparkle"} strokeWidth={1.7} /></span>
              <span className="group-title auto-row-name">{r.name}</span>
              <span className="group-detail auto-row-sub">{r.triggerText || describeTrigger(r.trigger)}<span aria-hidden> · </span>{r.error ? <span className="text-danger-text">{r.error}</span> : <NextRun a={r} />}</span>
              {r.lastStatus && <span className="auto-row-badge"><StatusBadge status={r.lastStatus} /></span>}
            </Link>
            <Icon name="chevron-right" className="size-4 shrink-0 text-faint-text rtl:-scale-x-100" />
          </li>
        ))}
      </ul>
    </>
  );
}

// ───────────────────────────── Memory ─────────────────────────────

/** The agent's own notes: the person reads and edits them; the agent reads them every time it wakes up. */
function AgentMemory({ a, store }: { a: UserAgentDto; store: AgentsStore }) {
  const t = useT("app.agents");
  const locale = useLocale();
  const { client, toast } = useApp();
  const now = useNow();
  const uid = useId();
  const [text, setText] = useState(a.memory);
  const [base, setBase] = useState(a.memory);   // what the draft started from
  const [busy, setBusy] = useState(false);
  const dirty = text !== base;
  const newer = a.memory !== base;               // the agent (or another device) wrote since
  // Nothing typed: follow the saved notes as the agent adds to them.
  useEffect(() => { if (!dirty && newer) { setText(a.memory); setBase(a.memory); } }, [a.memory, dirty, newer]);
  const save = async () => {
    setBusy(true);
    try {
      const out = await client.agents.update(a.id, { memory: text });
      store.upsert(out); setBase(out.memory); setText(out.memory);
      toast(t("memorySaved"), "success");
    } catch (e) { toast(errorMessage(e), "error"); }
    finally { setBusy(false); }
  };
  const count = text.length;
  return (
    <form className="ag-memory" onSubmit={(e) => { e.preventDefault(); if (dirty && count <= AGENT_MEMORY_MAX) void save(); }} data-testid="agent-memory">
      <p className="ag-panel-lead" id={`${uid}-lead`}>{t("memoryLead", { name: a.name })}</p>
      <textarea className="textarea ag-memory-ta" rows={12} value={text} aria-label={t("memoryLabel", { name: a.name })} aria-describedby={`${uid}-lead`} placeholder={t("memoryPlaceholder", { name: a.name })}
        aria-invalid={count > AGENT_MEMORY_MAX ? true : undefined} onChange={(e) => setText(e.target.value)} spellCheck data-testid="agent-memory-text" />
      {dirty && newer && (
        <AgentNote icon={<Icon name="info" />} action={<button type="button" className="btn btn-secondary btn-sm" onClick={() => { setText(a.memory); setBase(a.memory); }}>{t("memoryLoad")}</button>}>{t("memoryNewer", { name: a.name })}</AgentNote>
      )}
      <div className="ag-memory-foot">
        <p className="ag-memory-meta">
          <span data-testid="agent-memory-by">{a.memoryUpdatedAt && a.memoryBy
            ? t(a.memoryBy === "agent" ? "memoryByAgent" : "memoryByYou", { name: a.name, when: relativeFromNow(Date.parse(a.memoryUpdatedAt), now, locale) })
            : t("memoryNever")}</span>
          <span aria-hidden> · </span>
          <span className={cx("tabular-nums", count > AGENT_MEMORY_MAX && "text-danger-text")}>{t("memoryCount", { count: count.toLocaleString(locale), max: AGENT_MEMORY_MAX.toLocaleString(locale) })}</span>
        </p>
        <button type="button" className="btn btn-ghost" disabled={!dirty || busy} onClick={() => setText(base)} data-testid="agent-memory-revert">{t("revert")}</button>
        <button type="submit" className="btn btn-primary" disabled={!dirty || busy || count > AGENT_MEMORY_MAX} data-testid="agent-memory-save">{busy && <Spinner />}{t("save")}</button>
      </div>
    </form>
  );
}

// ───────────────────────────── Settings ─────────────────────────────

function AgentSettings({ a, store }: { a: UserAgentDto; store: AgentsStore }) {
  const t = useT("app.agents");
  const { client, toast, billing } = useApp();
  const f = useAgentDraft(() => draftOf(a), limitsFor(billing?.plan));
  const [busy, setBusy] = useState(false);
  const [upgrade, setUpgrade] = useState<string | null>(null);
  // Not editing: follow the saved agent (another device, or the assistant, changed it).
  useEffect(() => { if (!f.dirty) f.reset(draftOf(a)); // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [a.updatedAt]);
  const patch = patchOf(a, f.draft);
  const changed = Object.keys(patch).length > 0;
  const form = useRef<HTMLFormElement>(null);
  const save = async () => {
    f.markTried();
    if (f.problem) { focusInvalid(form.current); return; }
    setBusy(true);
    try {
      const out = await client.agents.update(a.id, patch);
      store.upsert(out); f.reset(draftOf(out)); setUpgrade(null);
      toast(t("saved"), "success");
    } catch (e) {
      const err = agentError(e);
      if (err.upgrade) setUpgrade(err.upgrade); else toast(err.text, "error");
    } finally { setBusy(false); }
  };
  return (
    <form ref={form} className="auto-form ag-form ag-settings" onSubmit={(e) => { e.preventDefault(); if (changed) void save(); }} noValidate data-testid="agent-settings">
      <AgentFields f={f} settings />
      {upgrade && <AgentUpgrade className="ag-form-upgrade" message={upgrade} onDismiss={() => setUpgrade(null)} />}
      <div className="auto-form-foot">
        <button type="button" className="btn btn-ghost" disabled={!changed || busy} onClick={() => { f.reset(draftOf(a)); setUpgrade(null); }} data-testid="agent-settings-revert">{t("revert")}</button>
        <button type="submit" className="btn btn-primary" disabled={!changed || busy} data-testid="agent-settings-save">{busy && <Spinner />}{t("save")}</button>
      </div>
    </form>
  );
}
