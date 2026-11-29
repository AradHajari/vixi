"use client";
// One teammate: stage stepper with the promotion rule, shadow proposals, tasks, scorecard, budget, delegations,
// digest settings, pause / retire / stop now.
import { useParams, useRouter } from "../../platform/router";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { HermesApiError, type AgentDto as Agent, AgentStage, AgentTaskDto as AgentTask, DelegationDto as Delegation, Scorecard } from "@hermes/client";
import { toneOf } from "./work-data";
import { errorMessage } from "../../lib/hermes";
import { Modal, cx } from "../ui";
import { Glyph } from "./glyphs";
import {
  Avatar, Btn, EmptyState, ErrorState, Field, Head, LoadingRows, Meter, Page, Pill, Section, Seg, Stat, ago, dateShort, money, pct, until, useAction, useLoad,
} from "./kit";
import { SendToMeeting } from "./meetings";
import { useWork } from "./org";
import { SpacePicker } from "./space-picker";
import { StagePill, agentSummary } from "./teammates";
import { useLocale, useT } from "../i18n/provider";

// Descriptions live in app.work.teammates.detail.ladder.<stage>.
const LADDER: Array<{ stage: AgentStage }> = [{ stage: "shadow" }, { stage: "supervised" }, { stage: "autonomous" }];
type Tab = "proposals" | "tasks" | "scorecard" | "spaces" | "budget" | "delegations" | "digest";
const pausedKey = (id: string) => `tavix:work:paused-from:${id}`;

export function TeammateDetail() {
  const tr = useT("app.work.teammates.detail");
  const ts = useT("app.work.teammates.stage");
  const common = useT("app.common");
  const { id } = useParams<{ id: string }>();
  const { client, can, myId, toast, who } = useWork();
  const router = useRouter();
  const agent = useLoad(() => client.work.agent(id), [client, id]);
  const score = useLoad(() => client.work.scorecard(id), [client, id]);
  const tasks = useLoad(() => client.work.tasks(id), [client, id]);
  const dels = useLoad(() => client.work.delegations(id), [client, id]);
  const [tab, setTab] = useState<Tab | null>(null);
  const [stageError, setStageError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<"retire" | "kill" | null>(null);
  const { busy, run } = useAction();

  const a = agent.data;
  const pending = (tasks.data ?? []).filter((t) => t.proposal && t.accepted === null);
  useEffect(() => {
    // (Someone who isn't the owner or an admin can't read a teammate's tasks: the 403 must not leave the page without a tab.)
    if (tab || !a || !(tasks.data || tasks.error)) return;
    // A teammate that lost its Spaces answers nothing: send its manager straight to the fix.
    setTab(a.spacesNone && (a.ownerId === myId || can("agents.manage")) ? "spaces" : a.stage === "shadow" || pending.length ? "proposals" : "tasks");
  }, [a, tasks.data, tasks.error, tab, pending.length, myId, can]);

  // A task that is queued or running changes on the server with nobody touching this page (a cold teammate takes a while to
  // start): look again every 3 s while one is active, and refresh the numbers when the last one ends.
  const active = (tasks.data ?? []).some((t) => !t.proposal && (t.status === "queued" || t.status === "running"));
  const hadActive = useRef(false);
  const reloadTasks = tasks.reload;
  const reloadScore = score.reload;
  useEffect(() => {
    if (!active) { if (hadActive.current) { hadActive.current = false; void reloadScore(); } return; }
    hadActive.current = true;
    const timer = setInterval(() => { if (document.visibilityState !== "hidden") void reloadTasks(); }, 3000);
    return () => clearInterval(timer);
  }, [active, reloadTasks, reloadScore]);

  if (agent.error && !a) return <Page><ErrorState error={agent.error} onRetry={agent.reload} /></Page>;
  if (!a) return <Page><div className="skel mb-4 h-14 w-72" /><div className="skel h-[104px]" /><LoadingRows n={4} className="mt-6" /></Page>;

  const manage = a.ownerId === myId || can("agents.manage");
  const refresh = () => { void agent.reload(); void score.reload(); void tasks.reload(); };
  const order: AgentStage[] = ["draft", "shadow", "supervised", "autonomous"];
  const next = a.stage === "paused" || a.stage === "retired" ? null : (order[order.indexOf(a.stage) + 1] ?? null);

  async function setStage(stage: AgentStage, override = false) {
    setStageError(null);
    await run(`stage-${stage}`, async () => {
      const prev = a!.stage;
      const out = await client.work.setStage(id, stage, override ? { override: true, reason: "Promoted from the teammate page" } : {});
      try { if (stage === "paused") localStorage.setItem(pausedKey(id), prev); else localStorage.removeItem(pausedKey(id)); } catch { /* ignore */ }
      agent.setData(out);
      toast(stage === "paused" ? tr("isPaused", { name: out.name }) : tr("isNow", { name: out.name, stage: tr(`stageLower.${stage}`) }), "success");
      refresh();
    }, (msg) => setStageError(msg));
  }
  /** Admins resume through the kill switch (control restores the stage it had, capped at supervised). */
  async function resume() {
    // Paused here: back to the stage it had (promotion rules apply). Stopped by the kill switch: the kill switch resumes it.
    let saved: string | null = null;
    try { saved = localStorage.getItem(pausedKey(id)); } catch { /* ignore */ }
    if (saved || !can("policy.manage")) return setStage(resumeTo());
    setStageError(null);
    await run("resume", async () => { await client.work.kill("agent", id, { resume: true }); toast(tr("backToWork", { name: a!.name }), "success"); refresh(); }, (msg) => setStageError(msg));
  }
  const resumeTo = (): AgentStage => { try { const v = localStorage.getItem(pausedKey(id)); if (v === "shadow" || v === "supervised" || v === "autonomous") return v; } catch { /* ignore */ } return "shadow"; };

  return (
    <Page>
      <Head
        back={{ href: "/app/work/teammates", label: tr("back") }}
        title={<span className="flex items-center gap-3"><Avatar name={a.name} agent tone={toneOf(a.id)} size="lg" /><span>{a.name}</span></span>}
        lede={<>{tr("owner", { owner: who(a.ownerId) })}{a.mailbox && <> · <span className="font-mono text-fs-13">{a.mailbox}</span></>}</>}
        actions={<>
          {a.stage !== "retired" && <SendToMeeting agentId={a.id} agentName={a.name} />}
          {manage && <>{a.stage === "paused"
            ? <Btn icon="play" busy={busy === "resume" || busy === `stage-${resumeTo()}`} onClick={() => void resume()}>{tr("resume")}</Btn>
            : a.stage !== "draft" && <Btn icon="pause" busy={busy === "stage-paused"} onClick={() => setStage("paused")}>{tr("pause")}</Btn>}
          <Btn kind="ghost" icon="trash" onClick={() => setConfirm("retire")}>{tr("retire")}</Btn>
          {can("policy.manage") && <Btn kind="ghost" className="btn-danger-outline" icon="power" onClick={() => setConfirm("kill")}>{tr("stopNow")}</Btn>}</>}
        </>}
      />
      <div className="-mt-3 mb-6 max-w-[70ch]">
        <p className="text-fs-13 text-muted" data-testid="teammate-summary">{agentSummary(a)}</p>
        {/* The full job prompt (tools, rules) is for the people who can change it. */}
        {manage && (
          <details className="wk-disclosure mt-2" data-testid="teammate-instructions">
            <summary><Glyph name="chevron" className="wk-disclosure-icon size-3.5" />{tr("instructions")}</summary>
            <pre className="wk-disclosure-body">{a.job}</pre>
          </details>
        )}
      </div>

      <section aria-label={tr("stage")} className="card p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2"><h2 className="text-fs-15 font-semibold tracking-tight">{tr("stage")}</h2><StagePill stage={a.stage} /></div>
          <p className="text-fs-13 text-muted">{tr("reviewedAccepted", { count: a.stats.proposals, pct: pct(a.stats.proposals ? a.stats.accepted / a.stats.proposals : null) })}</p>
        </div>
        <ol className="wk-stepper" data-testid="stage-stepper">
          {LADDER.map((s) => {
            const idx = order.indexOf(s.stage), cur = order.indexOf(a.stage);
            const state = a.stage === s.stage ? "current" : cur > idx ? "done" : "todo";
            return (
              <li key={s.stage} className="wk-step" data-state={state} aria-current={state === "current" ? "step" : undefined}>
                <span className="wk-step-bar" aria-hidden />
                <span className="wk-step-name">{ts(s.stage)}</span>
                <span className="wk-step-desc">{tr(`ladder.${s.stage}`)}</span>
              </li>
            );
          })}
        </ol>
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <p className="text-fs-13 text-muted min-w-0 flex-1" data-testid="promotion-rule">
            {a.stage === "draft" ? tr("rule.draft") : a.stage === "paused" ? tr("rule.paused") : score.data ? (score.data.promotion.eligible ? tr("rule.ready", { rate: pct(score.data.promotion.rate), decided: score.data.proposals.decided }) : score.data.promotion.needed ? tr("rule.needsMore", { count: score.data.promotion.needed, rate: pct(score.data.promotion.rate) }) : tr("rule.needsRate", { rate: pct(score.data.promotion.rate) })) : tr("rule.default")}
          </p>
          {manage && next && (
            <div className="flex flex-wrap gap-2">
              <Btn kind="primary" icon="up" busy={busy === `stage-${next}`} onClick={() => setStage(next)} data-testid="promote">{a.stage === "draft" ? tr("startShadow") : tr("moveTo", { stage: tr(`stageLower.${next}`) })}</Btn>
              {stageError && can("agents.manage") && a.stage !== "draft" && <Btn kind="secondary" onClick={() => setStage(next, true)} data-testid="override">{tr("override")}</Btn>}
            </div>
          )}
        </div>
        {stageError && <div className="mt-3"><ErrorState error={stageError} /></div>}
      </section>

      <div className="mt-8 mb-4 overflow-x-auto" style={{ scrollbarWidth: "none" }}>
        <Seg<Tab> label={tr("sections")} value={tab ?? "tasks"} onChange={setTab} options={[
          { value: "proposals", label: tr("tabs.proposals"), count: pending.length || undefined },
          { value: "tasks", label: tr("tabs.tasks") }, { value: "scorecard", label: tr("tabs.scorecard") },
          ...(manage ? [{ value: "spaces" as const, label: tr("tabs.spaces") }] : []), { value: "budget", label: tr("tabs.budget") },
          { value: "delegations", label: tr("tabs.delegations") }, { value: "digest", label: tr("tabs.digest") },
        ]} />
      </div>

      {(tab ?? "tasks") === "proposals" && <Proposals agent={a} tasks={tasks.data} error={tasks.error} retry={tasks.reload} manage={manage} onChanged={(t) => { tasks.setData((l) => (l ?? []).map((x) => (x.id === t.id ? t : x))); void agent.reload(); void score.reload(); }} />}
      {tab === "tasks" && <Tasks agent={a} mine={(dels.data ?? []).some((d) => d.grantorId === myId && !d.revokedAt && Date.parse(d.expiresAt) > Date.now())} tasks={tasks.data} error={tasks.error} retry={tasks.reload} onAdded={(t) => { tasks.setData((l) => [t, ...(l ?? [])]); setTimeout(() => void tasks.reload(), 2200); }} />}
      {tab === "scorecard" && <ScorecardView s={score.data} error={score.error} retry={score.reload} />}
      {tab === "spaces" && manage && <SpacesCard agent={a} onSaved={(x) => agent.setData(x)} />}
      {tab === "budget" && <Budget agent={a} manage={manage} onSaved={(x) => agent.setData(x)} />}
      {tab === "delegations" && <Delegations agent={a} list={dels.data} error={dels.error} retry={dels.reload} onChanged={dels.reload} />}
      {tab === "digest" && <Digest agent={a} manage={manage} onSaved={(x) => agent.setData(x)} />}

      <Modal open={confirm === "retire"} onClose={() => setConfirm(null)} size="sm" title={tr("retireTitle", { name: a.name })}
        description={tr("retireBody")}
        footer={<><Btn kind="ghost" onClick={() => setConfirm(null)}>{common("cancel")}</Btn><Btn kind="danger" busy={busy === "retire"} onClick={() => run("retire", async () => { await client.work.deleteAgent(id); toast(tr("retired", { name: a.name }), "success"); router.push("/app/work/teammates"); }, (m) => toast(m, "error"))}>{tr("retire")}</Btn></>} />
      <Modal open={confirm === "kill"} onClose={() => setConfirm(null)} size="sm" title={tr("stopTitle", { name: a.name })}
        description={tr("stopBody")}
        footer={<><Btn kind="ghost" onClick={() => setConfirm(null)}>{common("cancel")}</Btn><Btn kind="danger" icon="power" busy={busy === "kill"} onClick={() => run("kill", async () => { await client.work.kill("agent", id, { reason: "Stopped from the teammate page" }); try { localStorage.removeItem(pausedKey(id)); } catch { /* ignore */ } toast(tr("stopped", { name: a.name }), "success"); setConfirm(null); refresh(); }, (m) => toast(m, "error"))}>{tr("stopNow")}</Btn></>} />
    </Page>
  );
}

function Proposals({ agent, tasks, error, retry, manage, onChanged }: { agent: Agent; tasks: AgentTask[] | null; error: string | null; retry: () => void; manage: boolean; onChanged: (t: AgentTask) => void }) {
  const tr = useT("app.work.teammates.detail");
  const { client, toast } = useWork();
  const [busy, setBusy] = useState<string | null>(null);
  if (!tasks) return error ? <ErrorState error={error} onRetry={retry} /> : <LoadingRows n={4} />;
  const props = tasks.filter((t) => t.proposal);
  const pending = props.filter((t) => t.accepted === null);
  const reviewed = props.filter((t) => t.accepted !== null);
  async function decide(t: AgentTask, accept: boolean) {
    setBusy(t.id);
    try { onChanged(accept ? await client.work.acceptTask(agent.id, t.id) : await client.work.rejectTask(agent.id, t.id)); } catch (e) { toast(errorMessage(e), "error"); } finally { setBusy(null); }
  }
  async function acceptAll() {
    setBusy("all");
    try { for (const t of pending) onChanged(await client.work.acceptTask(agent.id, t.id)); toast(tr("acceptedN", { count: pending.length }), "success"); } catch (e) { toast(errorMessage(e), "error"); } finally { setBusy(null); }
  }
  return (
    <Section title={tr("tabs.proposals")} sub={agent.stage === "shadow" ? tr("proposalsShadowSub", { name: agent.name }) : tr("proposalsSub")}
      action={manage && pending.length > 1 ? <Btn size="sm" kind="secondary" icon="check" busy={busy === "all"} onClick={acceptAll}>{tr("acceptAll")}</Btn> : undefined}>
      {!props.length ? <EmptyState icon="eye" title={tr("noProposals")}>{agent.stage === "shadow" ? tr("noProposalsShadow") : tr("noProposalsOther")}</EmptyState> : (
        <ul className="group">
          {pending.map((t) => (
            <li key={t.id} className="group-row flex-wrap" data-testid="proposal">
              <span className="tile"><Glyph name="sparkle" /></span>
              <div className="min-w-0 flex-1 basis-[220px]">
                <p className="group-title">{t.title}</p>
                <p className="group-detail">{String(t.proposal!.reason ?? "")}</p>
                <p className="mt-1 text-xs text-faint-text"><span className="font-mono text-fs-13">{String(t.proposal!.action ?? "")}</span> · {ago(t.createdAt)}</p>
              </div>
              {manage && (
                <div className="flex gap-1.5">
                  <Btn size="sm" kind="ghost" disabled={!!busy} onClick={() => decide(t, false)} aria-label={tr("rejectAria", { title: t.title })}>{tr("reject")}</Btn>
                  <Btn size="sm" kind="primary" icon="check" busy={busy === t.id} disabled={!!busy} onClick={() => decide(t, true)} aria-label={tr("acceptAria", { title: t.title })}>{tr("accept")}</Btn>
                </div>
              )}
            </li>
          ))}
          {reviewed.slice(0, 20).map((t) => (
            <li key={t.id} className="group-row opacity-70" data-testid="proposal-reviewed">
              <span className="tile"><Glyph name={t.accepted ? "check" : "x"} /></span>
              <div className="min-w-0 flex-1"><p className="group-title truncate">{t.title}</p><p className="group-detail">{ago(t.createdAt)}</p></div>
              <Pill tone={t.accepted ? "ok" : "bad"}>{t.accepted ? tr("accepted") : tr("rejected")}</Pill>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

/** Queued only because Vixi AI is at capacity: the teammate's Vixi is in line and the task starts on its own. */
const inLine = (t: AgentTask) => t.status === "queued" && t.result?.waiting === "capacity";
/** Running, but control is still waking the teammate's computer and handing it its tools: nothing for the agent to report yet. */
const starting = (t: AgentTask) => t.status === "running" && t.result?.phase === "starting";
const TASK_TONE: Record<AgentTask["status"], "ok" | "warn" | "bad" | "accent" | undefined> = { done: "ok", waiting_approval: "warn", failed: "bad", running: "accent", queued: undefined, cancelled: undefined };
// Task status labels live in app.work.teammates.detail.taskStatus.<status>.
/** Why a failed task has no summary: control's `result.code` (app.work.teammates.detail.taskError.<code>). */
const TASK_ERROR_CODES = new Set(["no_report", "start_failed"]);

function Tasks({ agent, mine, tasks, error, retry, onAdded }: { agent: Agent; mine: boolean; tasks: AgentTask[] | null; error: string | null; retry: () => void; onAdded: (t: AgentTask) => void }) {
  const tr = useT("app.work.teammates.detail");
  const { client, toast, who, myId } = useWork();
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  // With a delegation from you, a task can run on your behalf (your access, logged as "<teammate> on behalf of you").
  const [behalf, setBehalf] = useState(false);
  const list = (tasks ?? []).filter((t) => !t.proposal);
  async function add(e: FormEvent) {
    e.preventDefault();
    if (!title.trim()) return;
    setBusy(true);
    try { onAdded(await client.work.createTask(agent.id, { title: title.trim(), ...(behalf && mine ? { input: { onBehalfOf: myId } } : {}) })); setTitle(""); toast(agent.stage === "shadow" ? tr("taskAddedShadow") : tr("taskSent"), "success"); } catch (err) { toast(errorMessage(err), "error"); } finally { setBusy(false); }
  }
  return (
    <Section title={tr("tabs.tasks")} sub={tr("tasksSub")}>
      <form onSubmit={add} className="mb-4 flex gap-2">
        <label htmlFor="tm-task" className="sr-only">{tr("giveTask")}</label>
        <input id="tm-task" className="input" placeholder={tr("giveNamedTask", { name: agent.name })} value={title} onChange={(e) => setTitle(e.target.value)} disabled={agent.stage === "paused" || agent.stage === "retired"} />
        <Btn kind="primary" type="submit" icon="send" busy={busy} disabled={!title.trim()}>{tr("send")}</Btn>
      </form>
      {mine && (
        <label className="-mt-2 mb-4 flex items-center gap-2 text-sm text-muted">
          <input type="checkbox" className="size-4 accent-[var(--fill)]" checked={behalf} onChange={(e) => setBehalf(e.target.checked)} data-testid="task-on-behalf" />
          {tr("onBehalf")}
        </label>
      )}
      {!tasks ? (error ? <ErrorState error={error} onRetry={retry} /> : <LoadingRows n={4} />) : !list.length ? <EmptyState icon="list" title={tr("noTasks")}>{tr("noTasksBody")}</EmptyState> : (
        <ul className="group">
          {list.slice(0, 30).map((t) => (
            <li key={t.id} className="group-row flex-wrap" data-testid="task-row">
              <div className="min-w-0 flex-1 basis-[220px]">
                <p className="group-title">{t.title}</p>
                <p className="group-detail">{inLine(t) ? tr("waitingCapacitySub") : starting(t) ? tr("startingSub") : (() => { const lead = typeof t.result?.summary === "string" ? t.result.summary : TASK_ERROR_CODES.has(String(t.result?.code)) ? tr(`taskError.${String(t.result?.code)}`) : tr("fromSource", { source: t.source }); return t.requestedBy ? tr("taskSubAsked", { lead, who: who(t.requestedBy), ago: ago(t.createdAt) }) : tr("taskSub", { lead, ago: ago(t.createdAt) }); })()}</p>
              </div>
              <span className="tabular-nums text-xs text-muted">{money(t.costCents, { exact: true })}</span>
              <Pill tone={TASK_TONE[t.status]}>{inLine(t) ? tr("taskStatus.waitingCapacity") : starting(t) ? tr("taskStatus.starting") : tr(`taskStatus.${t.status}`)}</Pill>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

function ScorecardView({ s, error, retry }: { s: Scorecard | null; error: string | null; retry: () => void }) {
  const tr = useT("app.work.teammates.detail");
  const locale = useLocale();
  if (!s) return error ? <ErrorState error={error} onRetry={retry} /> : <div className="skel h-[260px]" />;
  return (
    <Section title={tr("tabs.scorecard")} sub={tr("scoreSub")}>
      <div className="card p-4">
        <div className="grid grid-cols-2 gap-5 sm:grid-cols-3 lg:grid-cols-5" data-testid="scorecard">
          <Stat value={s.tasksDone.toLocaleString(locale)} label={tr("tasksCompleted")} hint={s.tasksFailed ? tr("neededHelp", { count: s.tasksFailed }) : undefined} />
          <Stat value={pct(s.acceptRate)} label={tr("acceptRate")} hint={tr("ofReviewed", { accepted: s.proposals.accepted, decided: s.proposals.decided })} />
          <Stat value={tr("hours", { hours: s.hoursSaved })} label={tr("timeSaved")} hint={tr("minPerTask", { minutes: s.baselineMinutesPerTask })} />
          <Stat value={s.avgCostCents === null ? "—" : money(s.avgCostCents, { exact: true })} label={tr("costPerTask")} />
          <Stat value={s.escalations} label={tr("escalations")} />
        </div>
        <div className="divider my-4" />
        <p className="text-fs-13 text-muted">{s.promotion.eligible ? tr("eligible") : tr("needsBefore", { count: s.promotion.needed })} {tr("spentThisMonth", { spent: money(s.spentCentsMonth, { exact: true }), budget: money(s.budgetCentsMonth) })}</p>
      </div>
    </Section>
  );
}

/** The Spaces a teammate reads. Assigning one is the grant; a teammate whose Spaces were taken away reads none until this is saved. */
function SpacesCard({ agent, onSaved }: { agent: Agent; onSaved: (a: Agent) => void }) {
  const tr = useT("app.work.teammates.detail");
  const tn = useT("app.work.teammates.new");
  const { client, toast, myId } = useWork();
  const spaces = useLoad(() => client.work.spaces(), [client]);
  const [selected, setSelected] = useState<string[]>(agent.spaceIds);
  const [refused, setRefused] = useState<string[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const { busy, run } = useAction();
  // The owner's Spaces cap what the teammate can read (our own are all in `spaces`).
  const ownerSpaces = useLoad(() => (agent.ownerId === myId ? Promise.resolve(null) : client.work.spaceIdsFor(agent.ownerId).catch(() => null)), [client, agent.ownerId, myId]);
  const ownerCan = (id: string) => !ownerSpaces.data || ownerSpaces.data.includes(id);
  const dirty = selected.length !== agent.spaceIds.length || selected.some((id) => !agent.spaceIds.includes(id));
  async function save() {
    setErr(null);
    await run("save", async () => {
      try {
        onSaved(await client.work.updateAgent(agent.id, { spaceIds: selected }));
        setRefused([]);
        toast(tr("spacesSaved"), "success");
      } catch (e) {
        // 403 details.spaceIds: Spaces the caller or the owner can't read.
        const ids = e instanceof HermesApiError && e.status === 403 && Array.isArray(e.details?.spaceIds) ? (e.details.spaceIds as string[]) : [];
        if (!ids.length) throw e;
        setRefused(ids);
      }
    }, (m) => setErr(m));
  }
  return (
    <Section title={tr("tabs.spaces")} sub={tn("spacesHelp")}>
      {agent.spacesNone && <div className="banner mb-4" role="status" data-testid="spaces-none"><Glyph name="eye" /><span>{tr("spacesNone")}</span></div>}
      {spaces.error && !spaces.data ? <ErrorState error={spaces.error} onRetry={spaces.reload} /> : !spaces.data ? <div className="skel h-32" /> : (
        <SpacePicker spaces={spaces.data} selected={selected} onChange={setSelected} ownerCan={ownerCan} refused={refused} onUnrefuse={(id) => setRefused((x) => x.filter((n) => n !== id))} />
      )}
      <p className="field-help mt-3">{tn("spacesPrivateNote")}</p>
      {err && <div className="mt-3"><ErrorState error={err} /></div>}
      <div className="mt-4"><Btn kind="primary" disabled={!dirty} busy={busy === "save"} onClick={save} data-testid="save-spaces">{tr("saveSpaces")}</Btn></div>
    </Section>
  );
}

function Budget({ agent, manage, onSaved }: { agent: Agent; manage: boolean; onSaved: (a: Agent) => void }) {
  const tr = useT("app.work.teammates.detail");
  const { client, toast } = useWork();
  const [v, setV] = useState(String(agent.budgetCentsMonth / 100));
  const [err, setErr] = useState<string | null>(null);
  const { busy, run } = useAction();
  const left = Math.max(0, agent.budgetCentsMonth - agent.spentCentsMonth);
  async function save(e: FormEvent) {
    e.preventDefault();
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0 || v.trim() === "") { setErr(tr("budgetInvalid")); return; }
    setErr(null);
    await run("save", async () => { onSaved(await client.work.updateAgent(agent.id, { budget: Math.round(n * 100) })); toast(tr("budgetSaved"), "success"); }, (m) => setErr(m));
  }
  return (
    <Section title={tr("tabs.budget")} sub={tr("budgetSub")}>
      <div className="card p-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <Stat value={money(agent.spentCentsMonth, { exact: true })} label={tr("spentOfBudget", { budget: money(agent.budgetCentsMonth) })} />
          <span className="text-fs-13 text-muted">{tr("left", { amount: money(left, { exact: true }) })}</span>
        </div>
        <div className="mt-3"><Meter value={agent.spentCentsMonth} max={agent.budgetCentsMonth} label={tr("budgetUsed")} /></div>
        {manage && (
          <form onSubmit={save} className="mt-5 flex flex-wrap items-end gap-2">
            <Field label={tr("monthlyBudget")} htmlFor="tm-budget-edit" error={err} className="min-w-[180px]">
              <input id="tm-budget-edit" className="input tabular-nums max-w-[180px]" inputMode="decimal" value={v} onChange={(e) => setV(e.target.value)} aria-invalid={!!err} />
            </Field>
            <Btn type="submit" kind="secondary" busy={busy === "save"} className="mb-[1px]">{tr("saveBudget")}</Btn>
          </form>
        )}
      </div>
    </Section>
  );
}

function Delegations({ agent, list, error, retry, onChanged }: { agent: Agent; list: Delegation[] | null; error: string | null; retry: () => void; onChanged: () => void }) {
  const tr = useT("app.work.teammates.detail");
  const { client, toast, myId, can, who } = useWork();
  const [tools, setTools] = useState("");
  const [scope, setScope] = useState("");
  const [date, setDate] = useState(() => new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10));
  const [err, setErr] = useState<string | null>(null);
  const { busy, run } = useAction();
  async function add(e: FormEvent) {
    e.preventDefault();
    const t = tools.split(",").map((x) => x.trim()).filter(Boolean);
    if (!t.length) { setErr(tr("toolsRequired")); return; }
    setErr(null);
    await run("add", async () => {
      await client.work.delegate({ agentId: agent.id, tools: t, resources: scope.trim() ? { scope: scope.split(",").map((x) => x.trim()).filter(Boolean) } : {}, expiresAt: new Date(`${date}T23:59:59`).toISOString() });
      setTools(""); setScope(""); toast(tr("delegationAdded"), "success"); onChanged();
    }, (m) => setErr(m));
  }
  const active = (list ?? []).filter((d) => !d.revokedAt && Date.parse(d.expiresAt) > Date.now());
  const past = (list ?? []).filter((d) => !active.includes(d));
  return (
    <Section title={tr("tabs.delegations")} sub={tr("delegationsSub", { name: agent.name })}>
      {!list ? (error ? <ErrorState error={error} onRetry={retry} /> : <LoadingRows n={2} />) : (
        <ul className="group mb-4">
          {!active.length && <li className="group-row text-fs-13 text-muted">{tr("noDelegations")}</li>}
          {[...active, ...past.slice(0, 5)].map((d) => (
            <li key={d.id} className={cx("group-row flex-wrap", !active.includes(d) && "opacity-60")} data-testid="delegation">
              <div className="min-w-0 flex-1 basis-[220px]">
                <p className="group-title">{tr("from", { who: d.grantorId === myId ? tr("you") : who(d.grantorId) })}</p>
                <p className="mt-1 flex flex-wrap gap-1">{d.tools.map((t) => <span key={t} className="badge font-mono text-fs-13">{t}</span>)}</p>
                <p className="group-detail mt-1">{Object.values(d.resources).flat().join(", ") || tr("anyResource")} · {d.revokedAt ? tr("revokedAgo", { ago: ago(d.revokedAt) }) : Date.parse(d.expiresAt) < Date.now() ? tr("endedOn", { date: dateShort(d.expiresAt) }) : tr("endsIn", { when: until(d.expiresAt) })}</p>
              </div>
              {active.includes(d) && (d.grantorId === myId || can("agents.manage")) && (
                <Btn size="sm" kind="ghost" busy={busy === d.id} onClick={() => run(d.id, async () => { await client.work.revokeDelegation(d.id); toast(tr("revoked"), "success"); onChanged(); }, (m) => toast(m, "error"))}>{tr("revoke")}</Btn>
              )}
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={add} className="card p-4">
        <p className="text-fs-15 font-semibold tracking-tight mb-3">{tr("delegateAccess")}</p>
        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_170px]">
          <Field label={tr("tools")} htmlFor="dl-tools" help={tr("toolsHelp")} error={err}><input id="dl-tools" className="input font-mono text-fs-13" value={tools} onChange={(e) => setTools(e.target.value)} placeholder="calendar.create_event" /></Field>
          <Field label={tr("appliesTo")} htmlFor="dl-scope" help={tr("optional")}><input id="dl-scope" className="input" value={scope} onChange={(e) => setScope(e.target.value)} placeholder={tr("scopePlaceholder")} /></Field>
          <Field label={tr("until")} htmlFor="dl-until"><input id="dl-until" type="date" className="input" value={date} min={new Date().toISOString().slice(0, 10)} onChange={(e) => setDate(e.target.value)} /></Field>
        </div>
        <div className="mt-4 flex justify-end"><Btn type="submit" kind="primary" icon="key" busy={busy === "add"}>{tr("delegate")}</Btn></div>
      </form>
    </Section>
  );
}

function Digest({ agent, manage, onSaved }: { agent: Agent; manage: boolean; onSaved: (a: Agent) => void }) {
  const tr = useT("app.work.teammates.detail");
  const common = useT("app.common");
  const { client, toast } = useWork();
  const [cadence, setCadence] = useState<"daily" | "weekly" | "off">((agent.digest?.cadence as "daily" | "weekly" | "off") ?? "weekly");
  const [channel, setChannel] = useState<"email" | "slack">((agent.digest?.channel as "email" | "slack") ?? "email");
  const { busy, run } = useAction();
  const st = agent.stats;
  const dirty = cadence !== agent.digest?.cadence || channel !== agent.digest?.channel;
  return (
    <Section title={tr("tabs.digest")} sub={tr("digestSub", { name: agent.name })}>
      <div className="grid gap-3 md:grid-cols-2">
        <div className="card p-4">
          <p className="label">{tr("howOften")}</p>
          <Seg label={tr("howOften")} value={cadence} onChange={setCadence} options={[{ value: "daily", label: tr("daily") }, { value: "weekly", label: tr("weekly") }, { value: "off", label: tr("off") }]} />
          <p className="label mt-4">{tr("where")}</p>
          <Seg label={tr("where")} value={channel} onChange={setChannel} options={[{ value: "email", label: tr("email") }, { value: "slack", label: "Slack" }]} />
          {manage && <div className="mt-5"><Btn kind="primary" disabled={!dirty} busy={busy === "save"} onClick={() => run("save", async () => { onSaved(await client.work.updateAgent(agent.id, { digest: { cadence, channel } })); toast(tr("digestSaved"), "success"); }, (m) => toast(m, "error"))}>{common("save")}</Btn></div>}
        </div>
        <div className="card p-4" data-testid="last-digest">
          <p className="label">{tr("whatsIn")}</p>
          <ul className="space-y-2 text-sm">
            <li className="flex gap-2"><Glyph name="check" className="mt-0.5 size-4 shrink-0 text-success" />{tr("tasksDoneSoFar", { count: st.tasksDone })}</li>
            <li className="flex gap-2"><Glyph name="clock" className="mt-0.5 size-4 shrink-0 text-warn" />{tr("itemsWaitingOnYou", { count: st.waiting })}</li>
            {st.lastTask && <li className="flex gap-2"><Glyph name={st.lastTask.status === "failed" ? "alert" : "list"} className={cx("mt-0.5 size-4 shrink-0", st.lastTask.status === "failed" ? "text-danger" : "text-faint-text")} />{tr("latest", { title: st.lastTask.title, ago: ago(st.lastTask.at) })}</li>}
          </ul>
          <p className="text-fs-13 text-muted mt-3">{tr("spendMonth", { amount: money(agent.spentCentsMonth, { exact: true }) })}</p>
        </div>
      </div>
    </Section>
  );
}
