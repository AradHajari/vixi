"use client";
// One workflow: graph, cost estimate, dry run (no side effects), run history with step evidence and replay.
import { useParams } from "../../platform/router";
import { useEffect, useState } from "react";
import { isDryRun, type CostEstimate, type WorkflowDto as Workflow, type WorkflowRunDto as WorkflowRun } from "@hermes/client";
import { flowFromKit, runErrorText, runSteps, stepErrorText, triggerFields, triggerText, type FlowGraph, type RunEvidence, type RunStep } from "./work-data";
import { cx } from "../ui";
import { Glyph } from "./glyphs";
import { WorkflowGraphView, nodeTypeLabel } from "./graph";
import { Btn, CopyField, Drawer, EmptyState, ErrorState, Head, LoadingRows, Page, Pill, Section, ago, dateTime, money, useAction, useLoad } from "./kit";
import { useWork } from "./org";
import { useT } from "../i18n/provider";
import { RUN_LABEL, RUN_TONE, TRIGGER_ICON, WorkflowStatus, triggerKind } from "./workflows";

const STEP_ICON: Record<RunStep["status"], string> = { pending: "clock", running: "refresh", retrying: "refresh", done: "check", failed: "x", skipped: "minus", waiting: "clock" };

export function WorkflowDetail() {
  const tr = useT("app.work.workflows.detail");
  const { id } = useParams<{ id: string }>();
  const { client, can, myId, toast, who } = useWork();
  const wf = useLoad(() => client.work.workflow(id), [client, id]);
  const est = useLoad(() => client.work.estimate(id), [client, id]);
  const runs = useLoad(() => client.work.runs(id), [client, id]);
  const [selected, setSelected] = useState<string | null>(null);
  const [dry, setDry] = useState<WorkflowRun | null>(null);
  const [open, setOpen] = useState<WorkflowRun | null>(null);
  const [err, setErr] = useState<string | null>(null);
  // What a webhook / form / manual start would send: used by Dry run and Run now (the steps read it as trigger.*).
  const [sample, setSample] = useState("");
  const { busy, run } = useAction();

  const w = wf.data;
  if (wf.error && !w) return <Page><ErrorState error={wf.error} onRetry={wf.reload} /></Page>;
  if (!w) return <Page><div className="skel mb-3 h-9 w-72" /><div className="skel mb-8 h-4 w-96 max-w-full" /><div className="skel h-[420px] rounded-2xl" /></Page>;

  const edit = can("workflows.create") && (w.ownerId === myId || can("agents.manage"));
  const graph = flowFromKit(w.graph);
  const lastLive = (runs.data ?? []).find((r) => r.mode === "live");
  const shown = dry ?? lastLive;
  const shownSteps = shown ? runSteps(shown, graph) : null;
  const node = selected ? graph.nodes.find((n) => n.id === selected) : null;
  const nodeStep = node ? shownSteps?.find((s) => s.nodeId === node.id) : null;
  // What the steps read from the trigger: the webhook card lists it and the sample input starts from it.
  const fields = triggerFields(graph);
  const samplePlaceholder = fields.length ? JSON.stringify(Object.fromEntries(fields.map((f) => [f, "…"]))) : '{"question": "…"}';

  const setStatus = (status: Workflow["status"]) => run(`status-${status}`, async () => {
    wf.setData(await client.work.updateWorkflow(id, { status }));
    toast(status === "active" ? tr("isOn") : tr("isPaused"), "success");
  }, (m) => setErr(m));
  const start = (mode: "dry" | "live") => run(mode, async () => {
    setErr(null);
    let payload: Record<string, unknown> = {};
    if (sample.trim()) {
      try { payload = JSON.parse(sample) as Record<string, unknown>; } catch { throw new Error(tr("sampleInvalid")); }
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error(tr("sampleNotObject", { example: "{\"question\": \"…\"}" }));
    }
    const r = await client.work.startRun(id, { mode, payload });
    if (isDryRun(r)) setDry(r.run); else { setOpen(r); toast(r.status === "waiting" ? tr("runWaiting") : tr("runStarted"), "success"); }
    void runs.reload(); void wf.reload();
  }, (m) => setErr(m));

  return (
    <Page>
      <Head
        back={{ href: "/app/work/workflows", label: tr("back") }}
        title={w.name}
        lede={<span className="flex flex-wrap items-center gap-2"><WorkflowStatus status={w.status} /><Pill icon={TRIGGER_ICON[triggerKind(w)] ?? "bolt"}>{triggerText(w.trigger)}</Pill><span>{w.agentId ? tr("metaAgent", { version: w.version, agent: who(w.agentId, tr("itsTeammate")), owner: who(w.ownerId) }) : tr("metaOwner", { version: w.version, owner: who(w.ownerId) })}</span></span>}
        actions={edit ? <>
          <Btn icon="eye" busy={busy === "dry"} onClick={() => start("dry")} data-testid="dry-run">{tr("dryRun")}</Btn>
          {w.status === "active" && <Btn icon="play" busy={busy === "live"} onClick={() => start("live")}>{tr("runNow")}</Btn>}
          {w.status === "active"
            ? <Btn icon="pause" busy={busy === "status-paused"} onClick={() => setStatus("paused")}>{tr("pause")}</Btn>
            : <Btn kind="primary" icon="power" busy={busy === "status-active"} onClick={() => setStatus("active")}>{tr("turnOn")}</Btn>}
        </> : undefined}
      />
      {w.description && <p className="text-fs-13 text-muted -mt-3 mb-6 max-w-[72ch]">{w.description}</p>}
      {edit && triggerKind(w) !== "schedule" && (
        <div className="mb-6 max-w-[720px]">
          <label htmlFor="wf-sample" className="text-sm font-medium">{tr.rich("sampleLabel", { muted: (c) => <span className="font-normal text-muted">{c}</span> })}</label>
          <p className="text-fs-13 text-muted mb-2">{tr("sampleHelp")}</p>
          <textarea id="wf-sample" className="textarea font-mono text-fs-13" rows={2} value={sample} onChange={(e) => setSample(e.target.value)} placeholder={samplePlaceholder} />
        </div>
      )}
      {w.webhookUrl && edit && (
        <div className="card p-4 mb-6 max-w-[720px]" data-testid="webhook">
          <p className="text-sm font-medium">{tr("webhookUrl")}</p>
          <p className="text-fs-13 text-muted mb-2">{tr(w.status === "active" ? "webhookHelp" : "webhookHelpOff")}</p>
          {fields.length > 0 && <p className="text-fs-13 text-muted mb-2" data-testid="webhook-fields">{tr("webhookFields", { fields: fields.join(", ") })}</p>}
          <CopyField value={w.webhookUrl} label={tr("webhookUrl")} testid="webhook-url" />
        </div>
      )}
      {err && <div className="mb-5"><ErrorState error={err} /></div>}

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_340px] xl:items-start">
        <div className="min-w-0">
          <WorkflowGraphView graph={graph} steps={shownSteps} selected={selected} onSelect={(n) => setSelected((s) => (s === n ? null : n))} label={tr("stepsOf", { name: w.name })} />
          <p className="text-fs-13 text-muted mt-2">{tr(dry ? "selectDry" : lastLive ? "selectLive" : "select")}</p>
        </div>
        <div className="flex min-w-0 flex-col gap-4">
          <div className="card p-4" aria-live="polite">
            {node ? (
              <>
                <p className="text-xs font-medium text-faint-text">{nodeTypeLabel(node.type)}</p>
                <p className="mt-1 font-medium">{node.config.label}</p>
                {typeof node.config.tool === "string" && <p className="mt-1 font-mono text-fs-13 text-muted">{node.config.tool}</p>}
                {node.config.detail && <p className="text-fs-13 text-muted mt-1">{node.config.detail}</p>}
                {nodeStep && <p className="text-fs-13 text-muted mt-2">{nodeStep.wouldDo ?? nodeStep.output ?? tr(`stepStatus.${nodeStep.status}`)}</p>}
              </>
            ) : <p className="text-fs-13 text-muted">{tr("selectPrompt")}</p>}
          </div>
          <Estimate est={est} />
        </div>
      </div>

      {dry && (
        <Section title={tr("dryRun")} sub={tr("dryRunSub")} action={<Btn size="sm" kind="ghost" onClick={() => setDry(null)}>{tr("clear")}</Btn>}>
          <div className="card p-4" data-testid="run-result">
            <div className="mb-4 flex flex-wrap items-center gap-2">
              <Pill tone={RUN_TONE[dry.status]}>{RUN_LABEL[dry.status]}</Pill>
              <span className="text-fs-13 text-muted">{tr("stepsCost", { count: Object.keys(dry.steps).length, cost: money(dry.costCents, { exact: true }) })}</span>
            </div>
            <StepTimeline steps={runSteps(dry, graph)} />
          </div>
        </Section>
      )}

      <Section title={tr("history")} sub={tr("historySub")}>
        {!runs.data ? (runs.error ? <ErrorState error={runs.error} onRetry={runs.reload} /> : <LoadingRows n={3} />) : !runs.data.length ? (
          <EmptyState icon="replay" title={tr("noRuns")}>{tr("noRunsBody")}</EmptyState>
        ) : (
          <ul className="group">
            {runs.data.map((r) => (
              <li key={r.id}>
                <button type="button" className="group-row w-full flex-wrap text-start transition-colors hover:bg-[var(--hover)]" onClick={() => setOpen(r)} data-testid="run-row">
                  <Pill tone={RUN_TONE[r.status]}>{RUN_LABEL[r.status]}</Pill>
                  <Pill>{r.mode === "dry" ? tr("dryRun") : tr("live")}</Pill>
                  {r.replayOf && <Pill icon="replay">{tr("replay")}</Pill>}
                  <span className="min-w-0 flex-1 text-sm text-muted">{ago(r.startedAt ?? r.createdAt)}{r.error && <span className="text-danger"> · {runErrorText(r, graph, tr)}</span>}</span>
                  <span className="tabular-nums text-sm text-muted">{money(r.costCents, { exact: true })}</span>
                  {!r.billed && <Pill tone="ok">{tr("notBilled")}</Pill>}
                  <Glyph name="chevron" className="size-4 text-faint-text" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <RunDrawer run={open} graph={graph} onClose={() => setOpen(null)} canReplay={edit} onReplayed={(r) => { setOpen(r); void runs.reload(); }} />
    </Page>
  );
}

// Step status labels live in app.work.workflows.detail.stepStatus.<status>.

function Estimate({ est }: { est: ReturnType<typeof useLoad<CostEstimate & { budgetCentsRun: number | null }>> }) {
  const tr = useT("app.work.workflows.detail");
  const e = est.data;
  return (
    <div className="card p-4" data-testid="estimate">
      <p className="text-xs font-medium text-faint-text">{tr("costEstimate")}</p>
      {!e ? (est.error ? <div className="mt-2"><ErrorState error={est.error} onRetry={est.reload} /></div> : <div className="mt-2 space-y-2"><div className="skel h-7 w-32" /><div className="skel h-4 w-48" /><div className="skel h-16" /></div>) : (
        <>
          <p className="wk-stat-v mt-1">{money(e.perRunCents, { exact: true })}{e.perRunMaxCents > e.perRunCents && `–${money(e.perRunMaxCents, { exact: true })}`}<span className="text-sm font-normal text-muted"> {tr("perRun")}</span></p>
          <p className="text-fs-13 text-muted">{e.monthlyCents !== null && e.runsPerMonth !== null ? tr("monthlyAbout", { amount: money(e.monthlyCents), runs: e.runsPerMonth }) : tr("runsWhenStarted")}</p>
          {e.breakdown.length > 0 && (
            <ul className="mt-3 space-y-1 border-t border-border pt-3 text-sm">
              {e.breakdown.map((b) => <li key={b.nodeId} className="flex justify-between gap-3"><span className="truncate text-muted">{b.nodeId.replace(/_/g, " ")} ({nodeTypeLabel(b.type as RunStep["type"])})</span><span className="tabular-nums">{money(b.cents, { exact: true })}</span></li>)}
            </ul>
          )}
          <ul className="mt-3 space-y-1 text-xs text-muted">
            <li className="flex gap-1.5"><Glyph name="check" className="mt-0.5 size-3.5 shrink-0 text-success" />{tr("neverBilled")}</li>
            {e.budgetCentsRun !== null && <li className="flex gap-1.5"><Glyph name="check" className="mt-0.5 size-3.5 shrink-0 text-success" />{tr("budgetCap", { amount: money(e.budgetCentsRun, { exact: true }) })}</li>}
          </ul>
        </>
      )}
    </div>
  );
}

function StepTimeline({ steps, detailed = false }: { steps: RunStep[]; detailed?: boolean }) {
  const tr = useT("app.work.workflows.detail");
  return (
    <ol className="wk-timeline">
      {steps.map((s) => (
        <li key={s.nodeId} className="wk-tl-item" data-status={s.status === "done" ? "succeeded" : s.status} data-testid="run-step">
          <span className="wk-tl-dot"><Glyph name={STEP_ICON[s.status]} /></span>
          <div className="min-w-0 pt-0.5">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3">
              <p className="text-sm font-medium">{s.label}</p>
              <span className="text-xs text-muted">{s.durationMs !== null && s.durationMs > 0 ? tr("statusDuration", { status: tr(`stepStatus.${s.status}`), seconds: (s.durationMs / 1000).toFixed(1) }) : tr(`stepStatus.${s.status}`)}</span>
            </div>
            {s.error && <p className="mt-1 text-fs-13 text-danger">{s.fault === "our" ? tr("ourSide", { error: stepErrorText(s, tr) }) : stepErrorText(s, tr)}</p>}
            {detailed && s.code && s.detail && <p className="mt-0.5 font-mono text-xs text-faint-text" data-testid="step-error-detail">{s.detail}</p>}
            {s.wouldDo && <p className="mt-1.5 rounded-lg bg-accent-soft px-2.5 py-1.5 text-fs-13 text-text" data-testid="would-do"><Glyph name="eye" className="me-1.5 inline size-3.5 align-[-2px] text-accent" />{s.wouldDo} <span className="text-muted">{tr("nothingSent")}</span></p>}
            {s.output && <p className="text-fs-13 text-muted mt-0.5">{s.output}</p>}
            {detailed && (
              <p className="mt-1 text-fs-12 text-faint-text">{s.attempts > 1 ? `${tr("attempts", { count: s.attempts })} · ` : ""}{s.costCents > 0 && `${money(s.costCents, { exact: true })} · `}<span className="font-mono text-fs-13 !text-fs-11">{tr("idemKey", { key: s.idempotencyKey })}</span></p>
            )}
            {s.evidence.length > 0 && <div className="mt-2 space-y-2">{s.evidence.map((ev, i) => <Evidence key={i} ev={ev} />)}</div>}
          </div>
        </li>
      ))}
    </ol>
  );
}

function Evidence({ ev }: { ev: RunEvidence }) {
  if (ev.kind === "screenshot" && ev.ref) return <Screenshot refId={ev.ref} label={ev.label} />;
  return (
    <div>
      <p className="mb-1 text-xs text-muted">{ev.label}</p>
      <pre className="wk-code">{ev.text}</pre>
    </div>
  );
}

/** A step's evidence object: a screenshot (browser steps) or control's JSON step record, shown as text. */
function Screenshot({ refId, label }: { refId: string; label: string }) {
  const tr = useT("app.work.workflows.detail");
  const { client } = useWork();
  const [url, setUrl] = useState<string | null>(null);
  const [record, setRecord] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let u: string | null = null, live = true;
    client.work.auditEvidence(refId).then(async (b) => {
      if (!b.type.startsWith("image/")) {
        const t = await b.text();
        let pretty = t;
        try { pretty = JSON.stringify(JSON.parse(t), null, 2); } catch { /* not JSON */ }
        if (live) setRecord(pretty);
        return;
      }
      u = URL.createObjectURL(b); if (live) setUrl(u);
    }, () => live && setFailed(true));
    return () => { live = false; if (u) URL.revokeObjectURL(u); };
  }, [client, refId]);
  if (record !== null) {
    return (
      <div>
        <p className="mb-1 text-xs text-muted">{tr("stepRecord")}</p>
        <pre className="wk-code max-h-56 overflow-auto" data-testid="evidence-record">{record}</pre>
      </div>
    );
  }
  return (
    <figure>
      <figcaption className="mb-1 text-xs text-muted">{label}</figcaption>
      <div className="relative overflow-hidden rounded-xl border border-border bg-[var(--hover)]" style={{ aspectRatio: "8 / 5" }}>
        {url ? <img src={url} alt={tr("screenshotAlt")} className="absolute inset-0 size-full object-cover" /> : failed ? <p className="absolute inset-0 grid place-items-center text-xs text-muted">{tr("evidenceMissing")}</p> : <div className="skel absolute inset-0 !rounded-none" />}
      </div>
    </figure>
  );
}

function RunDrawer({ run, graph, onClose, canReplay, onReplayed }: { run: WorkflowRun | null; graph: FlowGraph; onClose: () => void; canReplay: boolean; onReplayed: (r: WorkflowRun) => void }) {
  const tr = useT("app.work.workflows.detail");
  const { client, toast } = useWork();
  const { busy, run: act } = useAction();
  const [fresh, setFresh] = useState<WorkflowRun | null>(null);
  useEffect(() => {
    setFresh(null);
    if (run) client.work.run(run.id).then(setFresh, () => undefined);
  }, [client, run]);
  const r = fresh?.id === run?.id ? fresh : run;
  return (
    <Drawer open={!!run} onClose={onClose} testid="run-drawer"
      title={r ? tr(r.mode === "dry" ? "drawerDry" : "drawerRun", { date: dateTime(r.startedAt ?? r.createdAt) }) : tr("run")}
      sub={r ? <span className="flex flex-wrap items-center gap-2"><Pill tone={RUN_TONE[r.status]}>{RUN_LABEL[r.status]}</Pill><span className="tabular-nums">{money(r.costCents, { exact: true })}</span>{!r.billed && <Pill tone="ok">{tr("notBilled")}</Pill>}{r.replayOf && <Pill icon="replay">{tr("replay")}</Pill>}</span> : undefined}
      footer={r && canReplay ? <Btn kind="primary" icon="replay" busy={busy === "replay"} onClick={() => act("replay", async () => { const n = await client.work.replayRun(r.id); toast(tr("replayed"), "success"); onReplayed(isDryRun(n) ? n.run : n); }, (m) => toast(m, "error"))} data-testid="replay">{tr("replay")}</Btn> : undefined}>
      {r && (
        <>
          {r.error && <div className="mb-4"><ErrorState error={runErrorText(r, graph, tr) ?? r.error} /></div>}
          {r.triggerPayload && Object.keys(r.triggerPayload).length > 0 && (
            <div className="mb-5">
              <p className="mb-1 text-xs text-muted">{tr("startedWith")}</p>
              <pre className="wk-code">{JSON.stringify(r.triggerPayload, null, 2)}</pre>
            </div>
          )}
          <div className={cx(fresh ? "" : "opacity-90")}><StepTimeline steps={runSteps(r, graph)} detailed /></div>
        </>
      )}
    </Drawer>
  );
}
