"use client";
// The agent form: the fields New agent and Settings share (who it is, what it does, when it wakes up, what it may do
// alone), the draft hook behind them, and the New agent page with its templates. docs/AGENTS.md §6.
import { useId, useRef, useState } from "react";
import { AGENT_INSTRUCTIONS_MAX, AGENT_MODES, type AgentMode } from "@hermes/client";
import Link, { useRouter, useSearchParams } from "../../platform/router";
import { useT } from "../i18n/provider";
import { Spinner } from "../ui";
import { useApp } from "../app/app-root";
import { BackLink, Page, PageHeader } from "../app/page-kit";
import { Icon } from "../app/icons";
import { ComputerPicker } from "../automations/automations-page";
import { Field, focusInvalid } from "../automations/trigger-editor";
import { AgentAvatar, AgentUpgrade, agentError } from "./agent-parts";
import { AGENT_EMOJI, AGENT_TEMPLATES, blankDraft, checkinChoices, draftProblem, inputOf, limitsFor, templateCheckin, type AgentDraft, type AgentLimits, type AgentTemplate } from "./model";
import { useAgents } from "./use-agents";

/** The form's state: the draft, whether it was touched, and what is still wrong with it. */
export function useAgentDraft(init: () => AgentDraft, limits: AgentLimits) {
  const t = useT("app.agents");
  const [draft, setDraft] = useState<AgentDraft>(init);
  const [dirty, setDirty] = useState(false);
  const [tried, setTried] = useState(false);
  const problem = draftProblem(draft, limits);
  return {
    draft, dirty, tried, limits,
    /** The field that is wrong, once the user has tried to save. */
    bad: tried ? problem : null,
    problem: problem ? t(`problem.${problem}`, { max: limits.dailyRunsMax }) : null,
    update: (patch: Partial<AgentDraft>) => { setDraft((d) => ({ ...d, ...patch })); setDirty(true); },
    reset: (d: AgentDraft) => { setDraft(d); setDirty(false); setTried(false); },
    markTried: () => setTried(true),
  };
}
export type AgentForm = ReturnType<typeof useAgentDraft>;

/** Every field of an agent, in calm groups. `settings` adds where results go, the computer and the spend limit. */
export function AgentFields({ f, settings, autoFocus }: { f: AgentForm; settings?: boolean; autoFocus?: boolean }) {
  const t = useT("app.agents");
  const ta = useT("app.time.automations");
  const { draft, update, limits } = f;
  const uid = useId();
  const name = draft.name.trim() || t("fallbackName");
  const picked = AGENT_EMOJI.includes(draft.emoji);
  return (
    <>
      <div className="card auto-pad auto-fields">
        <div className="ag-id-row">
          <AgentAvatar emoji={draft.emoji.trim() || "🤖"} size="lg" />
          <Field label={t("field.name")} htmlFor={`${uid}-name`} className="min-w-0 flex-1" error={f.bad === "name" && f.problem}>
            <input id={`${uid}-name`} className="input" value={draft.name} maxLength={40} placeholder={t("field.namePlaceholder")} onChange={(e) => update({ name: e.target.value })}
              autoFocus={autoFocus} aria-invalid={f.bad === "name" || undefined} autoComplete="off" data-testid="agent-name" />
          </Field>
        </div>
        <Field label={t("field.emoji")} error={f.bad === "emoji" && f.problem}>
          <div className="ag-emoji">
            <div role="group" aria-label={t("field.emoji")} className="ag-emoji-set">
              {AGENT_EMOJI.map((e) => (
                <button key={e} type="button" className="icon-btn hit ag-emoji-btn" aria-pressed={draft.emoji === e} aria-label={t("field.emojiPick", { emoji: e })} onClick={() => update({ emoji: e })}>
                  <span aria-hidden>{e}</span>
                </button>
              ))}
            </div>
            <input className="input ag-emoji-own" aria-invalid={f.bad === "emoji" || undefined} aria-label={t("field.emojiOwn")} placeholder={t("field.emojiOwn")} value={picked ? "" : draft.emoji} maxLength={16}
              onChange={(e) => update({ emoji: e.target.value || "🤖" })} autoComplete="off" />
          </div>
        </Field>
        <Field label={t("field.role")} htmlFor={`${uid}-role`} hint={t("field.roleHint")}>
          <input id={`${uid}-role`} className="input" value={draft.role} maxLength={200} placeholder={t("field.rolePlaceholder")} onChange={(e) => update({ role: e.target.value })} autoComplete="off" data-testid="agent-role" />
        </Field>
      </div>

      <h2 className="section-title">{t("section.what")}</h2>
      <div className="card auto-pad auto-fields">
        <Field label={t("field.instructions")} htmlFor={`${uid}-ins`} hint={t("field.instructionsHint", { name })}>
          <textarea id={`${uid}-ins`} className="textarea" rows={5} maxLength={AGENT_INSTRUCTIONS_MAX} value={draft.instructions} placeholder={t("field.instructionsPlaceholder")}
            onChange={(e) => update({ instructions: e.target.value })} data-testid="agent-instructions" />
        </Field>
      </div>

      <h2 className="section-title">{t("section.when")}</h2>
      <div className="card auto-pad auto-fields">
        <div className="auto-row2">
          <Field label={t("field.checkin")} htmlFor={`${uid}-checkin`} hint={t("field.checkinHint")}>
            <select id={`${uid}-checkin`} className="select" value={draft.checkinMin == null ? "off" : String(draft.checkinMin)} data-testid="agent-checkin"
              onChange={(e) => update({ checkinMin: e.target.value === "off" ? null : Number(e.target.value) })}>
              {checkinChoices(limits).map((c) => (
                <option key={c.key} value={c.value == null ? "off" : String(c.value)} disabled={c.locked && draft.checkinMin !== c.value}>
                  {t(`checkin.${c.key}`)}{c.locked ? ` (${t("proOnly")})` : ""}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t("field.dailyRuns")} htmlFor={`${uid}-runs`} hint={t("field.dailyRunsHint", { name, max: limits.dailyRunsMax })} error={(f.bad === "dailyRuns" || f.bad === "dailyRunsPlan") && f.problem}>
            <span className="auto-num" data-suffix="">
              <input id={`${uid}-runs`} type="number" inputMode="numeric" min={1} max={limits.dailyRunsMax} className="input tabular-nums" value={Number.isFinite(draft.dailyRuns) ? draft.dailyRuns : ""} data-testid="agent-daily-runs"
                aria-invalid={f.bad === "dailyRuns" || f.bad === "dailyRunsPlan" || undefined}
                onChange={(e) => update({ dailyRuns: e.target.value === "" ? NaN : Math.round(Number(e.target.value)) })} />
              <span className="auto-num-suffix">{t("field.dailyRunsUnit")}</span>
            </span>
          </Field>
        </div>
        {settings && (
          <Field label={t("field.budget")} htmlFor={`${uid}-budget`} hint={t("field.budgetHint")} className="ag-half" error={f.bad === "budget" && f.problem}>
            <span className="auto-num ag-money">
              <span className="ag-money-sign" aria-hidden>$</span>
              <input id={`${uid}-budget`} type="number" inputMode="decimal" min={0.1} max={1000} step={0.5} className="input tabular-nums" placeholder={t("field.noLimit")} aria-invalid={f.bad === "budget" || undefined}
                value={draft.dailyBudgetCents == null ? "" : draft.dailyBudgetCents / 100}
                onChange={(e) => update({ dailyBudgetCents: e.target.value === "" ? null : Math.round(Number(e.target.value) * 100) })} />
            </span>
          </Field>
        )}
      </div>

      <h2 className="section-title" id={`${uid}-mode-h`}>{t("section.mode")}</h2>
      <div role="radiogroup" aria-labelledby={`${uid}-mode-h`} className="group ag-modes">
        {AGENT_MODES.map((m) => <ModeRow key={m} mode={m} name={`${uid}-mode`} checked={draft.mode === m} onPick={() => update({ mode: m })} />)}
      </div>
      <p className="ag-fine"><Icon name="shield" className="size-4 shrink-0" />{t("mode.payments")}</p>

      {settings && (
        <>
          <h2 className="section-title">{t("section.where")}</h2>
          <div className="card auto-pad auto-fields">
            <div className="auto-row2">
              <Field label={t("field.deliver")} htmlFor={`${uid}-deliver`} hint={t("field.deliverHint", { name })}>
                <select id={`${uid}-deliver`} className="select" value={draft.deliver} onChange={(e) => update({ deliver: e.target.value as AgentDraft["deliver"] })}>
                  {(["app", "telegram", "whatsapp", "email"] as const).map((v) => <option key={v} value={v}>{ta(`deliverTo.${v}`)}</option>)}
                </select>
              </Field>
              <ComputerPicker id={`${uid}-node`} value={draft.node ?? undefined} onChange={(node) => update({ node: node ?? null })} />
            </div>
          </div>
        </>
      )}
    </>
  );
}

function ModeRow({ mode, name, checked, onPick }: { mode: AgentMode; name: string; checked: boolean; onPick: () => void }) {
  const t = useT("app.agents");
  return (
    <label className="group-row ag-mode" data-testid={`agent-mode-${mode}`}>
      <input type="radio" name={name} value={mode} checked={checked} onChange={onPick} />
      <span className="min-w-0 flex-1">
        <span className="group-title block">{t(`mode.${mode}.label`)}{mode === "smart" && <span className="badge ag-mode-tag">{t("mode.recommended")}</span>}</span>
        <span className="group-detail block">{t(`mode.${mode}.hint`)}</span>
      </span>
      <Icon name="check" className="ag-mode-check" />
    </label>
  );
}

/** /app/agents/new (optional ?template=<key>): pick a starting point, make it yours, create. */
export function NewAgent() {
  const t = useT("app.agents");
  const sp = useSearchParams();
  const router = useRouter();
  const { client, toast, billing } = useApp();
  const { store } = useAgents();
  const limits = limitsFor(billing?.plan);
  const fromTemplate = (tp: AgentTemplate): AgentDraft => ({
    ...blankDraft(limits), emoji: tp.emoji, checkinMin: templateCheckin(tp, limits),
    ...(tp.key === "blank" ? {} : { name: t(`tpl.${tp.key}.name`), role: t(`tpl.${tp.key}.role`), instructions: t(`tpl.${tp.key}.instructions`) }),
  });
  const first = AGENT_TEMPLATES.find((x) => x.key === sp.get("template"));
  const [tpl, setTpl] = useState<string>(first?.key ?? "blank");
  const f = useAgentDraft(() => (first ? fromTemplate(first) : blankDraft(limits)), limits);
  const [busy, setBusy] = useState(false);
  const [upgrade, setUpgrade] = useState<string | null>(null);
  const form = useRef<HTMLFormElement>(null);
  // With a keyboard at hand the name is ready to be typed over; on touch the on-screen keyboard stays down.
  const pick = (tp: AgentTemplate) => {
    setTpl(tp.key); f.reset(fromTemplate(tp));
    if (window.matchMedia("(pointer: fine)").matches) requestAnimationFrame(() => { const n = form.current?.querySelector<HTMLInputElement>('[data-testid="agent-name"]'); n?.focus(); n?.select(); });
  };
  const save = async () => {
    f.markTried();
    if (f.problem) { focusInvalid(form.current); return; }
    setBusy(true);
    try {
      const a = await client.agents.create(inputOf(f.draft));
      store.upsert(a);
      toast(t("created", { name: a.name }), "success");
      router.replace(`/app/agents/${encodeURIComponent(a.id)}`);
    } catch (e) {
      const err = agentError(e);
      if (err.upgrade) setUpgrade(err.upgrade); else toast(err.text, "error");
      setBusy(false);
    }
  };
  return (
    <Page>
      <PageHeader back={<BackLink href="/app/agents">{t("title")}</BackLink>} title={t("newTitle")} description={t("newDescription")} />
      <section aria-labelledby="ag-tpl-h" className="ag-tpls-wrap">
        <h2 id="ag-tpl-h" className="section-title">{t("startFrom")}</h2>
        <div role="group" aria-labelledby="ag-tpl-h" className="ag-tpls vx-stagger">
          {AGENT_TEMPLATES.map((tp) => (
            <button key={tp.key} type="button" aria-pressed={tpl === tp.key} className="card ag-tpl" onClick={() => pick(tp)} data-testid={`agent-template-${tp.key}`}>
              <AgentAvatar emoji={tp.emoji} size="sm" />
              <span className="ag-tpl-name">{t(`tpl.${tp.key}.name`)}</span>
              <span className="ag-tpl-sub">{t(`tpl.${tp.key}.sub`)}</span>
            </button>
          ))}
        </div>
      </section>
      <form ref={form} className="auto-form ag-form" onSubmit={(e) => { e.preventDefault(); void save(); }} noValidate>
        <h2 className="section-title">{t("section.who")}</h2>
        <AgentFields f={f} />
        {upgrade && <AgentUpgrade className="ag-form-upgrade" message={upgrade} onDismiss={() => setUpgrade(null)} />}
        <div className="auto-form-foot">
          <Link href="/app/agents" className="btn btn-ghost">{t("cancel")}</Link>
          <button type="submit" className="btn btn-primary" disabled={busy} data-testid="agent-create">{busy && <Spinner />}{t("create")}</button>
        </div>
      </form>
    </Page>
  );
}
