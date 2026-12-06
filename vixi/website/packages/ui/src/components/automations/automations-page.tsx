"use client";
// Automations (docs/TIME.md §7.3): scheduled and "when something happens" AI tasks. List at /app/automations; one
// automation at /app/automations/:id (what it does, on/off, run history; Edit opens the form in a sheet); the New form at
// /app/automations/new (optional ?template=<key>; ?agent=<id> makes it that agent's routine, docs/AGENTS.md).
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { AutomationDto, AutomationRunDto, AutomationTestResult, ComputerNode, Trigger as TriggerT } from "@hermes/client";
import { describeTrigger, nextTriggerRuns } from "@hermes/client";
import { AutomationInput, Trigger, defaultCatchUp, isLiveRun, isTimeTrigger } from "@hermes/protocol";
import Link, { useParams, useRouter, useSearchParams } from "../../platform/router";
import { askConfirm } from "../../lib/confirm";
import { errorMessage } from "../../lib/hermes";
import { useLocale, useT } from "../i18n/provider";
import { cx, Empty, ErrorBox, Modal, Skeleton, Spinner, Toggle } from "../ui";
import { useApp } from "../app/app-root";
import { Page, PageHeader } from "../app/page-kit";
import { Icon } from "../app/icons";
import { MenuItem, MenuPopover } from "../app/chat/permission-menu";
import { useTime } from "../calendar/use-time";
import { fmtDateTime, relativeFromNow } from "../calendar/dates";
import { blankDraft, catchUpApplies, draftOf, instructionOf, isScheduled, statusTone, TEMPLATES, templatesFor, type Draft, type Template } from "./model";
import { Choice, Field, focusInvalid, Seg, SwitchRow, TriggerEditor } from "./trigger-editor";
import { fmtDateTimeIn, otherZone } from "./zone";
import { AgentChip } from "../agents/agent-parts";
import { useAgents } from "../agents/use-agents";
import "./automations.css";

type Tab = "scheduled" | "events";
type Filter = "active" | "paused" | "finished";

const BADGE = { ok: "badge-success", warn: "badge-warn", bad: "badge-danger", live: "badge-accent", quiet: "", none: "" } as const;

/** The last result, as a quiet badge. */
export function StatusBadge({ status }: { status: AutomationDto["lastStatus"] }) {
  const t = useT("app.time.automations.status");
  if (!status) return null;
  const tone = statusTone(status);
  return (
    <span className={cx("badge", BADGE[tone])} data-tone={tone} data-testid="automation-status">
      <span className={cx("dot", tone === "live" && "auto-live")} aria-hidden />{t(status)}
    </span>
  );
}

export function NextRun({ a }: { a: Pick<AutomationDto, "nextRunAt" | "state" | "trigger"> }) {
  const t = useT("app.time.automations");
  const locale = useLocale();
  if (a.state !== "active") return <>{t(a.state === "paused" ? "pausedShort" : "finishedShort")}</>;
  if (!a.nextRunAt) return <>{t("waiting")}</>;
  const at = Date.parse(a.nextRunAt);
  const zone = otherZone(a.trigger.tz);
  const when = zone ? fmtDateTimeIn(at, zone, locale) : fmtDateTime(at, locale);
  return <span title={when}>{t("next", { when: `${relativeFromNow(at, Date.now(), locale)}, ${when}` })}</span>;
}

const inFilter = (a: AutomationDto, f: Filter) => (f === "active" ? a.state === "active" : f === "paused" ? a.state === "paused" : a.state === "done" || a.state === "error");

// ───────────────────────────── list ─────────────────────────────

export function AutomationsPage() {
  const t = useT("app.time.automations");
  const router = useRouter();
  const { store, state } = useTime();
  const [tab, setTab] = useState<Tab>("scheduled");
  const [filter, setFilter] = useState<Filter>("active");
  const [error, setError] = useState<string | null>(null);
  const load = useMemo(() => () => store.loadAutomations().then(() => setError(null), (e) => setError(errorMessage(e))), [store]);
  useEffect(() => { void load(); }, [load]);
  const all = useMemo(() => Object.values(state.automations).sort((a, b) => a.createdAt.localeCompare(b.createdAt)), [state.automations]);
  const loaded = state.automationsLoaded;
  const inTab = all.filter((a) => (tab === "scheduled") === isScheduled(a));
  const shown = inTab.filter((a) => inFilter(a, filter));
  const describe = () => router.push(`/app?q=${encodeURIComponent(t("describePrompt"))}`);

  return (
    <Page>
      <PageHeader
        title={t("title")} description={t("description")}
        actions={<>
          <button type="button" className="btn btn-ghost" onClick={describe} data-testid="automation-describe"><Icon name="sparkle" className="size-4" />{t("describe")}</button>
          <Link href="/app/automations/new" className="btn btn-primary" data-testid="automation-new"><Icon name="plus" className="size-4" />{t("new")}</Link>
        </>}
      />

      <div className="auto-toolbar">
        <Seg<Tab> className="auto-tabs" label={t("tabsLabel")} value={tab} onChange={setTab} options={[{ value: "scheduled", label: t("tabScheduled"), icon: "clock" }, { value: "events", label: t("tabEvents"), icon: "bolt" }]} />
        <div role="radiogroup" aria-label={t("filterLabel")} className="auto-status">
          {(["active", "paused", "finished"] as const).map((f) => (
            <button key={f} type="button" role="radio" aria-checked={filter === f} className="chip chip-filter" onClick={() => setFilter(f)} data-testid={`automation-filter-${f}`}>
              {t(`filter.${f}`)}{loaded && <span className="auto-count">{inTab.filter((a) => inFilter(a, f)).length}</span>}
            </button>
          ))}
        </div>
      </div>

      {error && !loaded ? (
        <ErrorBox onRetry={() => void load()} retryLabel={t("retry")}><b className="font-medium">{t("loadError")}.</b> {error}</ErrorBox>
      ) : !loaded ? (
        <ListSkeleton rows={3} label={t("loading")} />
      ) : inTab.length === 0 ? (
        <div className="vx-fade" data-testid="automations-empty">
          <Empty icon={<Icon name={tab === "scheduled" ? "clock" : "bolt"} className="size-6" strokeWidth={1.6} />} title={t(`empty.${tab}.active`)}>{t(`empty.${tab}.body`)}</Empty>
          <Examples tab={tab} rows />
        </div>
      ) : (
        <>
          {shown.length === 0 ? (
            <div className="card vx-fade" data-testid="automations-empty"><Empty title={t(`empty.${tab}.${filter}`)} /></div>
          ) : (
            <ul key={`${tab}-${filter}`} className="group vx-stagger" aria-label={t("listLabel")}>
              {shown.map((a) => <AutomationRow key={a.id} a={a} />)}
            </ul>
          )}
          <Examples tab={tab} />
        </>
      )}
    </Page>
  );
}

function AutomationRow({ a }: { a: AutomationDto }) {
  const t = useT("app.time.automations");
  const { store } = useTime();
  const { byId } = useAgents();
  const agent = byId(a.agentId);   // a routine wears its agent's chip
  const finished = a.state === "done" || a.state === "error";
  return (
    <li className="group-row auto-row" data-testid="automation-card" data-state={a.state}>
      <Link href={`/app/automations/${encodeURIComponent(a.id)}`} className="auto-row-main">
        <span className="tile" aria-hidden><Icon name={a.icon ?? "sparkle"} strokeWidth={1.7} /></span>
        <span className="group-title auto-row-name">{a.name}</span>
        <span className="group-detail auto-row-sub">
          {a.triggerText || describeTrigger(a.trigger)}<span aria-hidden> · </span>
          {a.error ? <span className="text-danger-text">{a.error}</span> : <NextRun a={a} />}
        </span>
        {a.lastStatus && <span className="auto-row-badge"><StatusBadge status={a.lastStatus} /></span>}
      </Link>
      {agent && <AgentChip agent={agent} className="auto-row-agent" />}
      {!finished && <Toggle label={a.state === "active" ? t("pause") : t("resume")} checked={a.state === "active"} onChange={(v) => void store.patchAutomation(a, { state: v ? "active" : "paused" }).catch(() => undefined)} />}
    </li>
  );
}

/** Examples to start from: three rows in the empty state, a quiet line of chips under a list that has content. */
function Examples({ tab, rows }: { tab: Tab; rows?: boolean }) {
  const t = useT("app.time.automations");
  const href = (tp: Template) => `/app/automations/new?template=${tp.key}`;
  if (rows) {
    return (
      <ul className="group auto-tpls vx-stagger" aria-label={t("templates")} data-testid="automation-templates">
        {templatesFor(tab, 3).map((tp) => (
          <li key={tp.key}>
            <Link href={href(tp)} className="group-row" data-testid="automation-template">
              <span className="tile" aria-hidden><Icon name={tp.icon} strokeWidth={1.7} /></span>
              <span className="min-w-0 flex-1">
                <span className="group-title block">{t(`tpl.${tp.key}.name`)}</span>
                <span className="group-detail block">{t(`tpl.${tp.key}.sub`)}</span>
              </span>
              <Icon name="chevron-right" className="size-4 shrink-0 text-faint-text rtl:-scale-x-100" />
            </Link>
          </li>
        ))}
      </ul>
    );
  }
  return (
    <section aria-labelledby="auto-examples-h" data-testid="automation-templates">
      <h2 id="auto-examples-h" className="section-title">{t("templates")}</h2>
      <div className="auto-chips">
        {templatesFor(tab).map((tp) => (
          <Link key={tp.key} href={href(tp)} className="chip chip-filter" title={t(`tpl.${tp.key}.sub`)} data-testid="automation-template">
            <Icon name={tp.icon} strokeWidth={1.7} />{t(`tpl.${tp.key}.name`)}
          </Link>
        ))}
      </div>
    </section>
  );
}

/** Loading rows shaped like the list rows, same height, so the list that replaces them does not move the page. */
function ListSkeleton({ rows, label }: { rows: number; label: string }) {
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

// ───────────────────────────── one automation ─────────────────────────────

/** The webhook address is only returned by create / rotate (GET never has it). Kept for this session so leaving and reopening the page still shows it. */
const webhookReveal = new Map<string, string>();

const ICONS = ["sparkle", "sun", "inbox", "calendar", "people", "bolt", "card", "bell", "clock", "globe", "file-text", "search"];

export function AutomationDetailPage() {
  const params = useParams<{ id: string }>();
  const id = decodeURIComponent(params.id ?? "new");
  return id === "new" ? <NewAutomation /> : <SavedAutomation key={id} id={id} />;
}

/** The form's state: the draft, whether the user touched it, and what is still wrong with it. */
function useDraft(init: () => Draft) {
  const [draft, setDraft] = useState<Draft>(init);
  const [dirty, setDirty] = useState(false);
  const [tried, setTried] = useState(false);
  const t = useT("app.time.automations");
  const valid = AutomationInput.safeParse({ ...draft, name: draft.name.trim() || t("untitled") });
  const issue = valid.success ? null : valid.error.issues[0];
  return {
    draft, dirty, tried, valid,
    /** Where the first problem sits ("action.prompt", "trigger.cron"), once the user has tried to save. */
    bad: tried && issue ? issue.path.map(String).join(".") : null,
    problem: issue ? problemText(issue.path, t) ?? issue.message ?? t("invalid") : null,
    update: (patch: Partial<Draft>) => { setDraft((d) => ({ ...d, ...patch })); setDirty(true); },
    reset: (d: Draft) => { setDraft(d); setDirty(false); setTried(false); },
    markTried: () => setTried(true),
    markClean: () => setDirty(false),
  };
}
type DraftForm = ReturnType<typeof useDraft>;

function NewAutomation() {
  const t = useT("app.time.automations");
  const sp = useSearchParams();
  const router = useRouter();
  const { client, toast } = useApp();
  const { store } = useTime();
  const tpl = TEMPLATES.find((x) => x.key === sp.get("template"));
  const f = useDraft(() => (tpl ? tpl.draft() : blankDraft()));
  const [busy, setBusy] = useState(false);
  // ?agent=<id>: the new automation is that agent's routine (it runs with the agent's role, instructions and notes).
  const ta = useT("app.agents");
  const agents = useAgents();
  const agentId = sp.get("agent");
  const agent = agents.byId(agentId);
  const home = agent ? `/app/agents/${encodeURIComponent(agent.id)}?tab=routines` : "/app/automations";
  const form = useRef<HTMLFormElement>(null);
  const save = async () => {
    f.markTried();
    if (!f.valid.success) { focusInvalid(form.current); return; }
    setBusy(true);
    try {
      const a = await client.time.createAutomation(agent ? { ...f.valid.data, agentId: agent.id } : f.valid.data);
      if (a.webhookUrl) webhookReveal.set(a.id, a.webhookUrl);
      store.dispatch({ t: "automation.upsert", automation: a });
      if (agent) agents.store.refreshSoon(150);
      toast(t("created", { name: a.name }), "success");
      router.replace(`/app/automations/${encodeURIComponent(a.id)}`);
    } catch (e) { toast(errorMessage(e), "error"); setBusy(false); }
  };
  return (
    <Page>
      <PageHeader back={<BackLink href={agent ? home : undefined} label={agent?.name} />} title={agent ? ta("routine.newTitle") : t("newTitle")}
        description={agent ? <span className="auto-for" data-testid="automation-for-agent"><AgentChip agent={agent} />{ta("routine.newDescription", { name: agent.name })}</span> : t("newDescription")} />
      <form ref={form} className="auto-form" onSubmit={(e) => { e.preventDefault(); void save(); }} noValidate>
        <FormFields f={f} cards autoFocus={!tpl} />
        <div className="auto-form-foot">
          {f.problem && f.bad !== null && !atField(f.bad) && <p className="auto-problem" role="status">{f.problem}</p>}
          <Link href={home} className="btn btn-ghost">{t("cancel")}</Link>
          <button type="submit" className="btn btn-primary" disabled={busy} data-testid="automation-save">{busy && <Spinner />}{t("create")}</button>
        </div>
      </form>
    </Page>
  );
}

function SavedAutomation({ id }: { id: string }) {
  const t = useT("app.time.automations");
  const router = useRouter();
  const { client, toast, onEvent } = useApp();
  const { store, state } = useTime();
  const saved = state.automations[id] ?? null;
  const { byId: byAgent } = useAgents();
  const ta = useT("app.agents");
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<null | "run" | "dup" | "delete" | "rotate">(null);
  const [editing, setEditing] = useState(false);
  const [, bump] = useState(0);

  // Load the automation when opened directly (deep link).
  const load = useMemo(() => () => client.time.automation(id).then((a) => { store.dispatch({ t: "automation.upsert", automation: a }); setLoadErr(null); }, (e) => setLoadErr(errorMessage(e))), [client, id, store]);
  useEffect(() => { if (!saved) void load(); /* only when it is not in the store yet */ // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load]);

  if (!saved) {
    return (
      <Page>
        <PageHeader title={t("title")} back={<BackLink />} />
        {loadErr ? <ErrorBox onRetry={() => { setLoadErr(null); void load(); }} retryLabel={t("retry")}><b className="font-medium">{t("notFound")}.</b> {loadErr}</ErrorBox> : <ListSkeleton rows={3} label={t("loading")} />}
      </Page>
    );
  }

  const finished = saved.state === "done" || saved.state === "error";
  const agent = byAgent(saved.agentId);
  const hook = webhookReveal.get(saved.id) ?? null;
  const what = instructionFull(saved);
  const runNow = async () => {
    setBusy("run");
    try { await client.time.runAutomation(saved.id); toast(t("runStarted", { name: saved.name }), "success"); }
    catch (e) { toast(errorMessage(e), "error"); }
    finally { setBusy(null); }
  };
  const duplicate = async () => {
    const input = AutomationInput.safeParse({ ...draftOf(saved), name: t("copyName", { name: saved.name }).slice(0, 120) });
    if (!input.success) return;
    setBusy("dup");
    try {
      const a = await client.time.createAutomation(input.data);
      store.dispatch({ t: "automation.upsert", automation: a });
      router.push(`/app/automations/${encodeURIComponent(a.id)}`);
    } catch (e) { toast(errorMessage(e), "error"); }
    finally { setBusy(null); }
  };
  const rotate = async () => {
    if (!(await askConfirm({ title: t("rotateTitle"), body: t("rotateBody"), confirmLabel: t("rotate"), danger: true }))) return;
    setBusy("rotate");
    try {
      const a = await client.time.rotateAutomationWebhook(saved.id);
      if (a.webhookUrl) webhookReveal.set(saved.id, a.webhookUrl);
      bump((n) => n + 1);
      toast(t("rotated"), "success");
    } catch (e) { toast(errorMessage(e), "error"); }
    finally { setBusy(null); }
  };
  const remove = async () => {
    // The history lists every run (scheduled, webhook, Run now); the DTO's runCount only counts scheduled ones.
    const runs = await client.time.automationRuns(saved.id, 200).then((r) => r.length, () => saved.runCount);
    if (!(await askConfirm({ title: t("deleteTitle", { name: saved.name }), body: runs ? t("deleteBodyRuns", { count: runs }) : t("deleteBody"), confirmLabel: t("delete"), danger: true }))) return;
    setBusy("delete");
    try {
      await client.time.deleteAutomation(saved.id);
      toast(t("deletedOne", { name: saved.name }), "success");
      router.push("/app/automations");
      store.dispatch({ t: "automation.remove", id: saved.id });
    } catch (e) { toast(errorMessage(e), "error"); setBusy(null); }
  };

  return (
    <Page>
      <PageHeader
        back={<BackLink />}
        title={saved.name || t("untitled")}
        description={saved.triggerText || describeSafe(saved.trigger)}
        actions={<>
          <button type="button" className="btn btn-secondary" disabled={!!busy} onClick={() => void runNow()} data-testid="automation-run">{busy === "run" ? <Spinner /> : <Icon name="bolt" className="size-4" />}{t("runNow")}</button>
          <button type="button" className="btn btn-secondary" disabled={!!busy} onClick={() => setEditing(true)} data-testid="automation-edit"><Icon name="edit" className="size-4" />{t("edit")}</button>
          <MoreMenu onDuplicate={() => void duplicate()} onDelete={() => void remove()} disabled={!!busy} />
        </>}
      />

      <div className="group vx-rise" data-testid="automation-summary">
        <div className="group-row">
          <span className="tile" aria-hidden><Icon name={saved.icon ?? "sparkle"} strokeWidth={1.7} /></span>
          <div className="min-w-0 flex-1">
            <p className="group-title">{t(saved.state === "active" ? "stateOn" : saved.state === "paused" ? "pausedShort" : "finishedShort")}</p>
            <p className="group-detail">{saved.error ? <span className="text-danger-text">{saved.error}</span> : saved.state === "active" ? <NextRun a={saved} /> : saved.triggerText}</p>
          </div>
          {saved.lastStatus && <span className="max-sm:hidden"><StatusBadge status={saved.lastStatus} /></span>}
          {!finished && (
            <span className="contents" data-testid="automation-pause">
              <Toggle label={saved.state === "active" ? t("pause") : t("resume")} checked={saved.state === "active"} onChange={(v) => void store.patchAutomation(saved, { state: v ? "active" : "paused" }).catch(() => undefined)} />
            </span>
          )}
        </div>
        {agent && <div className="group-row auto-fact" data-testid="automation-agent"><span className="auto-fact-k">{ta("routine.agent")}</span><span className="auto-fact-v auto-fact-agent"><AgentChip agent={agent} />{ta("routine.runsAs", { name: agent.name })}</span></div>}
        {what && <div className="group-row auto-fact"><span className="auto-fact-k">{t(saved.kind === "reminder" ? "reminderText" : "what")}</span><span className="auto-fact-v">{what}</span></div>}
        <div className="group-row auto-fact"><span className="auto-fact-k">{t("deliver")}</span><span className="auto-fact-v">{t(`deliverTo.${saved.action.deliver ?? "app"}`)}</span></div>
      </div>

      {saved.trigger.type === "webhook" && <WebhookBox url={hook} onRotate={() => void rotate()} rotating={busy === "rotate"} />}

      <RunHistory a={saved} onEvent={onEvent} />
      <EditAutomation open={editing} saved={saved} onClose={() => setEditing(false)} onSaved={(a) => { if (a.webhookUrl) webhookReveal.set(saved.id, a.webhookUrl); setEditing(false); }} />
    </Page>
  );
}

/** The whole instruction (the list shows a short cut of it). */
function instructionFull(a: Pick<AutomationDto, "kind" | "action">): string {
  const s = a.kind === "reminder" ? a.action.text : a.kind === "run_spec" ? a.action.runSpec?.goal : a.action.prompt;
  return (s ?? "").trim() || instructionOf(a);
}

/** Edit in a sheet (a bottom sheet on phones): the same fields as New; one primary, Save. */
function EditAutomation({ open, saved, onClose, onSaved }: { open: boolean; saved: AutomationDto; onClose: () => void; onSaved: (a: AutomationDto) => void }) {
  const t = useT("app.time.automations");
  const { toast } = useApp();
  const { store } = useTime();
  const formId = useId();
  const f = useDraft(() => draftOf(saved));
  const [busy, setBusy] = useState(false);
  // A fresh draft each time the sheet opens.
  useEffect(() => { if (open) f.reset(draftOf(saved)); // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const close = async () => {
    if (f.dirty && !(await askConfirm({ title: t("discardTitle"), confirmLabel: t("discard"), danger: true }))) return;
    onClose();
  };
  const save = async () => {
    f.markTried();
    if (!f.valid.success) { focusInvalid(document.getElementById(formId)); return; }
    setBusy(true);
    try {
      const { paused: _p, kind: _k, ...rest } = f.valid.data;
      const after = await store.patchAutomation(saved, rest);
      f.markClean();
      toast(t("saved"), "success");
      onSaved(after);
    } catch { /* the store already showed why */ }
    finally { setBusy(false); }
  };
  return (
    <Modal
      open={open} onClose={() => void close()} size="lg" title={t("editTitle")}
      footer={<>
        <button type="button" className="btn btn-ghost" onClick={() => void close()}>{t("cancel")}</button>
        <button type="submit" form={formId} className="btn btn-primary" disabled={busy || !f.dirty} data-testid="automation-save">{busy && <Spinner />}{t("save")}</button>
      </>}
    >
      <form id={formId} className="auto-form" onSubmit={(e) => { e.preventDefault(); void save(); }} noValidate>
        <FormFields f={f} saved />
        {f.problem && f.bad !== null && !atField(f.bad) && <p className="auto-problem" role="status">{f.problem}</p>}
      </form>
    </Modal>
  );
}

/** Every field of an automation, in four calm groups. `cards` puts each group on its own card (the New page); the sheet shows them flat. */
function FormFields({ f, cards, saved, autoFocus }: { f: DraftForm; cards?: boolean; saved?: boolean; autoFocus?: boolean }) {
  const t = useT("app.time.automations");
  const { draft, update } = f;
  const uid = useId();
  const [more, setMore] = useState(() => !!(draft.maxRuns || draft.endsAt || draft.cooldownMin || draft.dailyCap));
  const updAction = (patch: Partial<Draft["action"]>) => update({ action: { ...draft.action, ...patch } });
  const box = cx("auto-fields", cards && "card auto-pad");
  const plain = describeSafe(draft.trigger);
  const badTrigger = !!f.bad?.startsWith("trigger");
  return (
    <>
      <div className={box}>
        <Field label={t("name")} htmlFor={`${uid}-name`}>
          <input id={`${uid}-name`} className="input" value={draft.name} maxLength={120} placeholder={t("namePlaceholder")} onChange={(e) => update({ name: e.target.value })} autoFocus={autoFocus} />
        </Field>
        <Field label={t("icon")}>
          <div role="group" aria-label={t("icon")} className="auto-icons">
            {ICONS.map((ic) => (
              <button key={ic} type="button" aria-pressed={(draft.icon ?? "sparkle") === ic} aria-label={ic} className="icon-btn" onClick={() => update({ icon: ic })}>
                <Icon name={ic} strokeWidth={1.7} />
              </button>
            ))}
          </div>
        </Field>
        {draft.kind !== "run_spec" && (
          <Field label={t("kind")}>
            <Seg<"agent" | "reminder"> label={t("kind")} value={draft.kind} onChange={(k) => {
              if (k === draft.kind) return;
              if (k === "reminder") update({ kind: "reminder", action: { ...draft.action, text: draft.action.text || draft.action.prompt?.slice(0, 1000) || "" } });
              else update({ kind: "agent", action: { ...draft.action, prompt: draft.action.prompt || draft.action.text || "" } });
            }} options={[{ value: "agent", label: t("kindAgent") }, { value: "reminder", label: t("kindReminder") }]} />
          </Field>
        )}
      </div>

      <h2 className="section-title">{t("when")}{plain && <span className="auto-title-note">{plain}</span>}</h2>
      <div className={box} data-invalid={badTrigger || undefined}>
        <TriggerEditor value={draft.trigger} onChange={(trigger) => update({ trigger })} saved={saved} />
        {badTrigger && <p className="field-error" role="alert">{f.problem}</p>}
        <Preview id={saved ? "saved" : "draft"} trigger={draft.trigger} />
      </div>

      <h2 className="section-title">{t(draft.kind === "reminder" ? "reminderText" : "what")}</h2>
      <div className={box}>
        {draft.kind === "reminder" ? (
          <div>
            <textarea aria-label={t("reminderText")} className="textarea" rows={2} maxLength={1000} value={draft.action.text ?? ""} placeholder={t("reminderPlaceholder")} onChange={(e) => updAction({ text: e.target.value })} aria-invalid={f.bad === "action.text" || undefined} />
            {f.bad === "action.text" && <p className="field-error" role="alert">{f.problem}</p>}
          </div>
        ) : draft.kind === "run_spec" ? (
          <Field label={t("goal")} htmlFor={`${uid}-goal`} hint={t("runSpecHint", { count: draft.action.runSpec?.members.length ?? 0 })}>
            <textarea id={`${uid}-goal`} className="textarea" rows={4} value={draft.action.runSpec?.goal ?? ""} onChange={(e) => updAction({ runSpec: { ...(draft.action.runSpec ?? { members: [] }), goal: e.target.value } as Draft["action"]["runSpec"] })} />
          </Field>
        ) : (
          <Field label={t("instructions")} htmlFor={`${uid}-prompt`} hint={t("instructionsHint")} error={f.bad === "action.prompt" && f.problem}>
            <textarea id={`${uid}-prompt`} className="textarea" rows={4} maxLength={20000} value={draft.action.prompt ?? ""} placeholder={t("instructionsPlaceholder")} onChange={(e) => updAction({ prompt: e.target.value })} aria-invalid={f.bad === "action.prompt" || undefined} />
          </Field>
        )}
        <div className="auto-row2">
          <Field label={t("deliver")} htmlFor={`${uid}-deliver`}>
            <Choice id={`${uid}-deliver`} label={t("deliver")} value={draft.action.deliver ?? "app"} onChange={(v) => updAction({ deliver: v })}
              options={(["app", "telegram", "whatsapp", "email"] as const).map((v) => ({ value: v, label: t(`deliverTo.${v}`) }))} />
          </Field>
          {draft.kind !== "reminder" && <ComputerPicker id={`${uid}-node`} value={draft.action.node} onChange={(node) => updAction({ node })} />}
        </div>
        <div className="auto-switches">
          <SwitchRow label={t("silentOk")} hint={t("silentOkHint")} checked={draft.action.silentOk !== false} onChange={(v) => updAction({ silentOk: v })} />
          <SwitchRow label={t("createTodo")} hint={t("createTodoHint")} checked={!!draft.action.createTodo} onChange={(v) => updAction({ createTodo: v || undefined })} />
          <SwitchRow label={t("showOnCalendar")} hint={t("showOnCalendarHint")} checked={!!draft.showOnCalendar} onChange={(v) => update({ showOnCalendar: v })} />
        </div>
      </div>

      <button type="button" className="btn btn-ghost btn-sm auto-more" aria-expanded={more} aria-controls={`${uid}-more`} onClick={() => setMore((m) => !m)}>
        <Icon name="chevron-right" className="auto-chev size-3.5" />{t("moreOptions")}
      </button>
      <div id={`${uid}-more`} className="vx-collapse" data-open={more}>
        <div inert={!more || undefined}>
          <div className={cx(box, "auto-more-box")}>
            {catchUpApplies(draft.trigger.type) && (
              <Field label={t("catchUp")} hint={t("catchUpHint")}>
                <Seg<"on" | "off"> label={t("catchUp")} value={(draft.catchUp ?? defaultCatchUp(draft.trigger.type)) ? "on" : "off"} onChange={(v) => update({ catchUp: v === "on" })}
                  options={[{ value: "on", label: t("catchUpOn") }, { value: "off", label: t("catchUpOff") }]} />
              </Field>
            )}
            <p className="field-help auto-flush">{t("limitsHint")}</p>
            <div className="auto-row2">
              <Field label={t("endsAt")} htmlFor={`${uid}-ends`}>
                <input id={`${uid}-ends`} type="datetime-local" className="input" value={toLocal(draft.endsAt)} onChange={(e) => update({ endsAt: e.target.value ? new Date(e.target.value).toISOString() : null })} />
              </Field>
              <Field label={t("maxRuns")} htmlFor={`${uid}-max`} hint={t("maxRunsHint")}>
                <input id={`${uid}-max`} type="number" min={1} inputMode="numeric" className="input tabular-nums" value={draft.maxRuns ?? ""} placeholder={t("noLimit")} onChange={(e) => update({ maxRuns: e.target.value ? Number(e.target.value) : null })} />
              </Field>
            </div>
            <div className="auto-row2">
              <Field label={t("cooldown")} htmlFor={`${uid}-cool`} hint={t("cooldownHint")}>
                <input id={`${uid}-cool`} type="number" min={0} inputMode="numeric" className="input tabular-nums" value={draft.cooldownMin ?? ""} placeholder="0" onChange={(e) => update({ cooldownMin: e.target.value ? Number(e.target.value) : undefined })} />
              </Field>
              <Field label={t("dailyCap")} htmlFor={`${uid}-cap`}>
                <input id={`${uid}-cap`} type="number" min={1} inputMode="numeric" className="input tabular-nums" value={draft.dailyCap ?? ""} placeholder={t("noLimit")} onChange={(e) => update({ dailyCap: e.target.value ? Number(e.target.value) : undefined })} />
              </Field>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}

/** Problems the form shows at their own field; anything else is said next to the save button. */
const atField = (bad: string) => bad === "action.text" || bad === "action.prompt" || bad.startsWith("trigger");

function problemText(path: ReadonlyArray<PropertyKey>, t: (k: string) => string): string | null {
  const p = path.map(String).join(".");
  if (p === "action.text") return t("needText");
  if (p === "action.prompt") return t("needPrompt");
  if (p.startsWith("trigger.url") || p.startsWith("trigger.source.url")) return t("needUrl");
  if (p.startsWith("trigger.cron")) return t("badCron");
  if (p.startsWith("trigger.condition")) return t("needCondition");
  if (p.startsWith("trigger")) return t("badTrigger");
  return null;
}

const toLocal = (iso: string | null | undefined) => { if (!iso) return ""; const d = new Date(iso); const p = (n: number) => String(n).padStart(2, "0"); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`; };
const describeSafe = (tr: TriggerT) => { try { return Trigger.safeParse(tr).success ? describeTrigger(tr) : undefined; } catch { return undefined; } };

function BackLink({ href, label }: { href?: string; label?: string }) {
  const t = useT("app.time.automations");
  return <Link href={href ?? "/app/automations"} className="btn btn-ghost btn-sm auto-back"><Icon name="chevron-left" className="size-4 rtl:-scale-x-100" />{label ?? t("title")}</Link>;
}

function MoreMenu({ onDuplicate, onDelete, disabled }: { onDuplicate: () => void; onDelete: () => void; disabled?: boolean }) {
  const t = useT("app.time.automations");
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const close = useMemo(() => (o?: { refocus?: boolean }) => { setOpen(false); if (o?.refocus) btn.current?.focus(); }, []);
  return (
    <div ref={root} className="relative">
      <button ref={btn} type="button" className="icon-btn icon-btn-lg" aria-haspopup="menu" aria-expanded={open} aria-label={t("more")} title={t("more")} disabled={disabled} onClick={() => setOpen((o) => !o)} data-testid="automation-more">
        <Icon name="more" />
      </button>
      <MenuPopover open={open} onClose={close} anchor={root} label={t("more")} align="end" className="auto-menu">
        <MenuItem icon={<Icon name="copy" className="size-[18px]" />} onSelect={() => { setOpen(false); onDuplicate(); }}>{t("duplicate")}</MenuItem>
        <div className="menu-sep" role="separator" />
        <button type="button" role="menuitem" tabIndex={-1} className="menu-item menu-item-danger" onClick={() => { setOpen(false); onDelete(); }} data-testid="automation-delete"><Icon name="trash" />{t("delete")}</button>
      </MenuPopover>
    </div>
  );
}

/** The address a webhook automation is called at. Shown once (after create or "make new address"), then hidden for good. */
function WebhookBox({ url, onRotate, rotating }: { url: string | null; onRotate: () => void; rotating: boolean }) {
  const t = useT("app.time.automations.trigger");
  const [copied, setCopied] = useState(false);
  useEffect(() => { setCopied(false); }, [url]);
  return (
    <section aria-labelledby="auto-hook-h" data-testid="webhook-url">
      <h2 id="auto-hook-h" className="section-title">{t("webhookUrl")}</h2>
      <div className="card auto-pad auto-fields">
        {url ? <code className="auto-code" data-testid="webhook-address">{url}</code> : null}
        <p className="field-help auto-flush">{url ? t("webhookHint") : t("webhookHidden")}</p>
        <div className="auto-inline">
          {url && <button type="button" className="btn btn-secondary btn-sm" onClick={() => void navigator.clipboard?.writeText(url).then(() => setCopied(true), () => undefined)} data-testid="webhook-copy">{copied ? t("webhookCopied") : t("webhookCopy")}</button>}
          <button type="button" className="btn btn-ghost btn-sm" disabled={rotating} onClick={onRotate} data-testid="webhook-rotate">{rotating && <Spinner />}{t("webhookRotate")}</button>
        </div>
      </div>
    </section>
  );
}

/** Next 5 runs (instant, local) for time triggers; the server's dry run (debounced) for everything, incl. "would have matched". */
function Preview({ id, trigger }: { id: string; trigger: TriggerT }) {
  const t = useT("app.time.automations");
  const locale = useLocale();
  const { client } = useApp();
  const parsed = Trigger.safeParse(trigger);
  const local = useMemo(() => (parsed.success && isTimeTrigger(trigger.type) ? nextTriggerRuns(trigger, new Date(), 5) : []), [trigger, parsed.success]);
  const [server, setServer] = useState<AutomationTestResult | null>(null);
  const [loading, setLoading] = useState(false);
  const key = JSON.stringify(trigger);
  useEffect(() => {
    if (!parsed.success) { setServer(null); return; }
    let live = true;
    setLoading(true);
    const tm = setTimeout(() => {
      client.time.testAutomation(id, trigger).then((r) => { if (live) setServer(r); }, (e) => { if (live) setServer({ ok: false, error: errorMessage(e) }); }).finally(() => { if (live) setLoading(false); });
    }, 500);
    return () => { live = false; clearTimeout(tm); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, id, client]);
  const runs = server?.nextRuns?.length ? server.nextRuns.map((x) => Date.parse(x)) : local.map((d) => +d);
  const matches = server?.matches ?? [];
  return (
    <div className="auto-preview" aria-live="polite" data-testid="automation-preview">
      <p className="auto-preview-title">{runs.length || !matches.length ? t("nextRuns") : t("wouldMatch")}{loading && <Spinner className="size-3" />}</p>
      {!parsed.success ? <p className="auto-preview-note">{t("previewInvalid")}</p>
        : runs.length ? (
          <ol className="auto-runs-preview">{runs.slice(0, 5).map((r) => <li key={r}><span className="dot auto-tick" aria-hidden />{fmtDateTime(r, locale)}<span className="text-faint-text"> · {relativeFromNow(r, Date.now(), locale)}</span></li>)}</ol>
        ) : matches.length ? (
          <ol className="auto-runs-preview">{matches.slice(0, 5).map((m, i) => <li key={i}><span className="dot auto-tick" aria-hidden /><span className="min-w-0 truncate">{m.text}</span><span className="shrink-0 text-faint-text"> · {fmtDateTime(Date.parse(m.at), locale)}</span></li>)}</ol>
        ) : server?.error ? <p className="auto-preview-note text-danger-text">{server.error}</p>
        : loading ? <Skeleton className="h-4 w-48" /> : <p className="auto-preview-note">{t("previewNone")}</p>}
    </div>
  );
}

export function ComputerPicker({ id, value, onChange }: { id: string; value: string | undefined; onChange: (v: string | undefined) => void }) {
  const t = useT("app.time.automations");
  const { client } = useApp();
  const [nodes, setNodes] = useState<ComputerNode[] | null>(null);
  useEffect(() => { let live = true; client.computers().then((n) => { if (live) setNodes(n); }, () => { if (live) setNodes([]); }); return () => { live = false; }; }, [client]);
  return (
    <Field label={t("computer")} htmlFor={id} hint={t("computerHint")}>
      <select id={id} className="select" value={value ?? ""} onChange={(e) => onChange(e.target.value || undefined)} disabled={nodes === null}>
        <option value="">{t("computerAny")}</option>
        {(nodes ?? []).map((n) => <option key={n.id} value={n.id}>{n.name}{n.online ? "" : ` (${t("offline")})`}</option>)}
        {value && nodes && !nodes.some((n) => n.id === value) && <option value={value}>{value}</option>}
      </select>
    </Field>
  );
}

const DOT = { ok: "var(--success)", warn: "var(--warn)", bad: "var(--danger)", live: "var(--accent)", quiet: "var(--faint)", none: "var(--faint)" } as const;

function took(ms: number, locale: string): string {
  const [n, unit] = ms < 90_000 ? [Math.max(1, Math.round(ms / 1000)), "second"] as const : [Math.round(ms / 60_000), "minute"] as const;
  try { return new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "short" }).format(n); } catch { return `${n} ${unit === "second" ? "s" : "min"}`; }
}

/** Run history as a timeline: a hairline with one dot per run (green done, amber needs you, red failed); a run opens to its details. */
function RunHistory({ a, onEvent }: { a: AutomationDto; onEvent: (kind: string, fn: (b: unknown) => void) => () => void }) {
  const t = useT("app.time.automations");
  const { client, toast } = useApp();
  const [runs, setRuns] = useState<AutomationRunDto[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [stopping, setStopping] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  // A run that is still going opens by itself (once), so Stop is in reach without hunting for it.
  const opened = useRef(new Set<string>());
  const load = useMemo(() => () => client.time.automationRuns(a.id).then((r) => {
    setRuns(r); setErr(null);
    const live = r.find((x) => isLiveRun(x.status) && !opened.current.has(x.id));
    if (live) { opened.current.add(live.id); setOpenId(live.id); }
  }, (e) => setErr(errorMessage(e))), [client, a.id]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => onEvent("automation.run", (b) => { if ((b as { id?: string } | null)?.id === a.id) void load(); }), [onEvent, a.id, load]);
  const stop = async (r: AutomationRunDto) => {
    setStopping(r.id);
    try {
      const out = await client.time.cancelAutomationRun(a.id, r.id);
      setRuns((rs) => rs?.map((x) => (x.id === out.id ? out : x)) ?? rs);
      toast(out.status === "cancelled" ? t("runStopped", { name: a.name }) : t("runAlreadyDone"), out.status === "cancelled" ? "success" : "info");
    } catch (e) { toast(errorMessage(e), "error"); }
    finally { setStopping(null); }
  };
  return (
    <section aria-labelledby="auto-history-h">
      <h2 id="auto-history-h" className="section-title">{t("history")}{runs && runs.length > 0 && <span className="auto-title-note">{t("historyCount", { count: runs.length })}</span>}</h2>
      {err && !runs ? <ErrorBox onRetry={() => void load()} retryLabel={t("retry")}>{err}</ErrorBox>
        : !runs ? <ListSkeleton rows={2} label={t("loading")} />
        : !runs.length ? <div className="card vx-fade"><Empty icon={<Icon name="clock" className="size-6" strokeWidth={1.6} />} title={t("noRuns")} /></div>
        : (
          <ol className="card auto-tl vx-stagger" data-testid="automation-runs">
            {runs.map((r) => <RunItem key={r.id} r={r} open={openId === r.id} onToggle={() => setOpenId((o) => (o === r.id ? null : r.id))} onStop={() => void stop(r)} stopping={stopping === r.id} />)}
          </ol>
        )}
    </section>
  );
}

function RunItem({ r, open, onToggle, onStop, stopping }: { r: AutomationRunDto; open: boolean; onToggle: () => void; onStop: () => void; stopping: boolean }) {
  const t = useT("app.time.automations");
  const ts = useT("app.time.automations.status");
  const locale = useLocale();
  const uid = useId();
  const when = r.firedAt ?? r.scheduledFor;
  const whenText = when ? fmtDateTime(Date.parse(when), locale) : "";
  const tone = statusTone(r.status);
  const live = isLiveRun(r.status);
  const ms = r.firedAt && r.finishedAt ? Date.parse(r.finishedAt) - Date.parse(r.firedAt) : 0;
  const result = r.error ?? r.summary;
  return (
    <li className="auto-run" data-tone={tone} data-testid="automation-run-row">
      <button type="button" className="auto-run-head" aria-expanded={open} aria-controls={`${uid}-d`} onClick={onToggle}>
          <span className={cx("auto-run-dot", live && "auto-live")} style={{ background: DOT[tone] }} aria-hidden />
          <span className="auto-run-main">
            <span className="auto-run-line"><span className="auto-run-status">{ts(r.status)}</span><span className="auto-run-time">{whenText}</span></span>
            {result && <span className={cx("auto-run-sub", r.error && "text-danger-text")}>{result}</span>}
          </span>
        <Icon name="chevron-down" className="auto-chev-down size-4 shrink-0 text-faint-text" />
      </button>
      <div id={`${uid}-d`} className="vx-collapse" data-open={open}>
        <div inert={!open || undefined}>
          <div className="auto-run-more">
            <dl className="auto-run-facts">
              {r.scheduledFor && <div><dt>{t("runDetails.planned")}</dt><dd>{fmtDateTime(Date.parse(r.scheduledFor), locale)}</dd></div>}
              {r.firedAt && <div><dt>{t("runDetails.started")}</dt><dd>{fmtDateTime(Date.parse(r.firedAt), locale)}</dd></div>}
              {ms > 0 && <div><dt>{t("runDetails.took")}</dt><dd>{took(ms, locale)}</dd></div>}
              {r.costCents != null && r.costCents > 0 && <div><dt>{t("runDetails.cost")}</dt><dd>${(r.costCents / 100).toFixed(2)}</dd></div>}
            </dl>
            <div className="auto-inline">
              {live && (
                <button type="button" className="btn btn-secondary btn-sm" disabled={stopping} onClick={onStop} aria-label={t("stopRun")} data-testid="automation-run-stop">
                  {stopping ? <Spinner /> : <Icon name="stop" className="size-3.5" />}{t("stop")}
                </button>
              )}
              {r.sessionId && <Link href={`/app?s=${encodeURIComponent(r.sessionId)}`} className="btn btn-secondary btn-sm" aria-label={t("openRun", { when: whenText })}><Icon name="chat" className="size-3.5" />{t("runDetails.openChat")}</Link>}
            </div>
          </div>
        </div>
      </div>
    </li>
  );
}
