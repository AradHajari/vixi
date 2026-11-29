"use client";
// Admin › Kill switch: stop a teammate, pause a workflow, cut a connector, or stop everything.
import { useState } from "react";
import type { AgentDto, KillTarget, Source, WorkflowDto as Workflow } from "@hermes/client";
import { sourceLabel, toneOf, triggerText } from "../work-data";
import { Modal } from "../../ui";
import { Glyph } from "../glyphs";
import { Avatar, Btn, EmptyState, ErrorState, LoadingRows, PROVIDER, Pill, Section, useAction, useLoad } from "../kit";
import { useT } from "../../i18n/provider";
import { useWork } from "../org";

export function KillSection() {
  const t = useT("app.work.admin.kill");
  const c = useT("app.common");
  const { client, cur, toast, who } = useWork();
  const state = useLoad(async () => {
    const [agents, workflows, spaces] = await Promise.all([client.work.agents().catch(() => [] as AgentDto[]), client.work.workflows().catch(() => [] as Workflow[]), client.work.spaces().catch(() => [])]);
    const details = await Promise.all(spaces.filter((s) => s.kind !== "personal").map((s) => client.work.space(s.id).catch(() => null)));
    // Workspace connections (org:<id>) are what the kill switch cuts; one row per connection.
    const byConn = new Map<string, Source & { spaceName: string; connectorId: string }>();
    for (const s of details) for (const x of s?.sources ?? []) {
      const id = x.connectionRef?.startsWith("org:") ? x.connectionRef.slice(4) : null;
      if (id && !byConn.has(id)) byConn.set(id, { ...x, spaceName: s!.name, connectorId: id });
    }
    return { agents: agents.filter((a) => a.stage !== "retired"), workflows, sources: [...byConn.values()] };
  }, [client]);
  const [confirmOrg, setConfirmOrg] = useState(false);
  const [typed, setTyped] = useState("");
  const [result, setResult] = useState<string | null>(null);
  const { busy, run } = useAction();
  const kill = (target: KillTarget, id: string | null, resume = false) => run(`${target}:${id}${resume ? ":resume" : ""}`, async () => {
    const r = await client.work.kill(target, id, resume ? { resume: true } : { reason: "Stopped from Admin › Kill switch" });
    const msg = resume ? t(`resumed.${target}`) : target === "org" ? t("orgStopped", { affected: r.affected, ms: r.elapsedMs }) : t(`stopped.${target}`, { ms: r.elapsedMs });
    toast(msg, "success");
    if (target === "org") { setResult(msg); setConfirmOrg(false); setTyped(""); }
    await state.reload();
  }, (m) => toast(m, "error"));
  const d = state.data;

  return (
    <>
      <div className="banner"><Glyph name="info" />{t("notice")}</div>
      {result && <div className="banner wk-banner-ok mt-3" role="status" data-testid="kill-result"><Glyph name="check" />{result}</div>}

      {state.error && !d ? <div className="mt-6"><ErrorState error={state.error} onRetry={state.reload} /></div> : !d ? <div className="mt-6"><LoadingRows n={4} /></div> : (
        <>
          <Section title={t("agents.title")} className="!mt-8">
            {d.agents.length === 0 ? <EmptyState icon="bot" title={t("agents.empty")} /> : (
              <ul className="group">
                {d.agents.map((a) => (
                  <li key={a.id} className="group-row">
                    <Avatar name={a.name} agent tone={toneOf(a.id)} />
                    <span className="min-w-0 flex-1"><span className="group-title block">{a.name}</span><span className="group-detail block">{t("agents.owner", { name: who(a.ownerId) })}</span></span>
                    {a.stage === "paused" ? <><Pill>{t("agents.stopped")}</Pill><Btn size="sm" kind="ghost" icon="play" busy={busy === `agent:${a.id}:resume`} onClick={() => void kill("agent", a.id, true)}>{t("agents.resume")}</Btn></> : <Btn kind="ghost" className="btn-danger-outline" size="sm" icon="power" busy={busy === `agent:${a.id}`} onClick={() => void kill("agent", a.id)}>{t("agents.stop", { name: a.name })}</Btn>}
                  </li>
                ))}
              </ul>
            )}
          </Section>
          <Section title={t("workflows.title")}>
            {d.workflows.length === 0 ? <EmptyState icon="flow" title={t("workflows.empty")} /> : (
              <ul className="group">
                {d.workflows.map((w) => (
                  <li key={w.id} className="group-row">
                    <span className="tile"><Glyph name="flow" /></span>
                    <span className="min-w-0 flex-1"><span className="group-title block truncate">{w.name}</span><span className="group-detail block">{triggerText(w.trigger)}</span></span>
                    {w.status !== "active" ? <Pill>{w.status === "paused" ? t("workflows.paused") : t("workflows.draft")}</Pill> : <Btn kind="ghost" className="btn-danger-outline" size="sm" icon="pause" busy={busy === `workflow:${w.id}`} onClick={() => void kill("workflow", w.id)}>{t("workflows.pause", { name: w.name })}</Btn>}
                  </li>
                ))}
              </ul>
            )}
          </Section>
          {d.sources.length > 0 && (
            <Section title={t("connectors.title")} sub={t("connectors.sub")}>
              <ul className="group">
                {d.sources.map((s) => {
                  const p = PROVIDER[s.provider] ?? { label: s.provider, glyph: "doc" };
                  return (
                    <li key={s.id} className="group-row">
                      <span className="tile"><Glyph name={p.glyph} /></span>
                      <span className="min-w-0 flex-1"><span className="group-title block truncate">{sourceLabel(s)}</span><span className="group-detail block">{p.label} · {s.spaceName}</span></span>
                      {s.status === "paused" ? <Btn size="sm" kind="ghost" busy={busy === `connector:${s.connectorId}:resume`} onClick={() => void kill("connector", s.connectorId, true)}>{t("connectors.reconnect")}</Btn> : <Btn kind="secondary" size="sm" busy={busy === `connector:${s.connectorId}`} onClick={() => void kill("connector", s.connectorId)}>{t("connectors.disconnect")}</Btn>}
                    </li>
                  );
                })}
              </ul>
            </Section>
          )}
        </>
      )}

      <Section title={t("all.title")}>
        <div className="card p-4 flex flex-wrap items-center justify-between gap-4 !border-danger/40">
          <div className="min-w-0 flex-1 basis-[260px]">
            <p className="font-medium">{t("all.heading", { org: cur.org.name })}</p>
            <p className="text-fs-13 text-muted mt-1">{t("all.sub")}</p>
          </div>
          <div className="flex gap-2">
            {cur.org.settings?.killedAt ? <Btn kind="secondary" icon="play" busy={busy === "org:null:resume"} onClick={() => void kill("org", null, true)}>{t("all.turnOn")}</Btn> : null}
            <Btn kind="danger" icon="power" onClick={() => setConfirmOrg(true)}>{t("all.title")}</Btn>
          </div>
        </div>
      </Section>

      <Modal open={confirmOrg} onClose={() => { setConfirmOrg(false); setTyped(""); }} size="sm" title={t("confirm.title")}
        description={t("confirm.description", { org: cur.org.name })}
        footer={<>
          <Btn kind="ghost" onClick={() => { setConfirmOrg(false); setTyped(""); }}>{c("cancel")}</Btn>
          <Btn kind="danger" icon="power" disabled={typed.trim() !== cur.org.name} busy={busy === "org:null"} onClick={() => void kill("org", null)}>{t("all.title")}</Btn>
        </>}>
        <label htmlFor="kill-confirm" className="label">{t.rich("confirm.type", { org: cur.org.name, b: (x) => <span className="font-semibold">{x}</span> })}</label>
        <input id="kill-confirm" className="input" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" data-testid="kill-confirm" />
      </Modal>
    </>
  );
}
