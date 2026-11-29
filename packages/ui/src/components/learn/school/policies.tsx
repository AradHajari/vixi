"use client";
// School policies: tutor defaults (each with a "lock for every class" switch), safety, retention and LMS
// defaults, saved as one PATCH /edu/school/policy; then the audit trail (GET /edu/school/audit).
import { useMemo, useState } from "react";
import type { ClassPolicy, SchoolPolicy, SchoolPolicyField } from "@hermes/protocol";
import { errorMessage } from "../../../lib/hermes";
import { Spinner, Toggle, cx } from "../../ui";
import { useApp } from "../../app/app-root";
import { useLocale, useT } from "../../i18n/provider";
import { LearnGlyph, LoadState, useEdu, useLoad, useRelDay } from "../ui";
import { Segmented } from "../teach/kit";
import { Avatar, Block, Row } from "./bits";
import { RETENTION_OPTIONS, afterActor, auditLine, fmtRetention, policyPatch, tutorModeLabel } from "./logic";

const MODE_VALUES: Array<ClassPolicy["tutorMode"]> = ["student_choice", "explain", "socratic", "cram"];

export function PoliciesTab({ policy, onSaved }: { policy: SchoolPolicy; onSaved: (p: SchoolPolicy) => void }) {
  const t = useT("app.learn.school.policies");
  const ts = useT("app.learn.school");
  const tc = useT("app.common");
  const locale = useLocale();
  const relDay = useRelDay();
  const MODES = MODE_VALUES.map((value) => ({ value, label: tutorModeLabel(ts, value) }));
  const edu = useEdu();
  const { toast } = useApp();
  const [draft, setDraft] = useState<SchoolPolicy>(policy);
  const [saving, setSaving] = useState(false);
  const audit = useLoad("school-audit", () => edu.schoolAudit(30));
  const patch = useMemo(() => policyPatch(policy, draft), [policy, draft]);
  const set = (p: Partial<SchoolPolicy>) => setDraft((d) => ({ ...d, ...p }));
  const setDefault = <K extends SchoolPolicyField>(k: K, v: SchoolPolicy["defaults"][K]) => setDraft((d) => ({ ...d, defaults: { ...d.defaults, [k]: v } }));
  const setLock = (k: SchoolPolicyField, v: boolean) => setDraft((d) => ({ ...d, locks: { ...d.locks, [k]: v } }));

  async function save() {
    if (!patch) return;
    setSaving(true);
    try {
      const r = await edu.updateSchoolPolicy(patch);
      onSaved(r.policy);
      setDraft(r.policy);
      toast(t("saved"), "success");
      void audit.reload();
    } catch (e) { toast(errorMessage(e), "error"); } finally { setSaving(false); }
  }

  return (
    <div className="max-w-[var(--page)] space-y-8" data-testid="school-policies">
      <Block title={t("everyClass")} description={t("everyClassDescription")}>
        <div className="group">
          <Row title={t("defaultMode")} hint={t("defaultModeHint")}>
            <div className="flex w-full min-w-0 flex-wrap items-center justify-between gap-2">
              <Segmented label={t("defaultMode")} value={draft.defaults.tutorMode} onChange={(v) => setDefault("tutorMode", v)} options={MODES} />
              <LockSwitch field="tutorMode" value={draft.locks.tutorMode} onChange={setLock} />
            </div>
          </Row>
          <Row title={t("allowFinal")} hint={t("allowFinalHint")}>
            <div className="flex items-center gap-3 max-sm:w-full max-sm:justify-between">
              <LockSwitch field="allowFinalAnswers" value={draft.locks.allowFinalAnswers} onChange={setLock} />
              <Toggle id="sp-answers" label={t("allowFinal")} checked={draft.defaults.allowFinalAnswers} onChange={(v) => setDefault("allowFinalAnswers", v)} />
            </div>
          </Row>
          <Row title={t("readChats")} hint={t("readChatsHint")}>
            <div className="flex items-center gap-3 max-sm:w-full max-sm:justify-between">
              <LockSwitch field="transcriptsVisible" value={draft.locks.transcriptsVisible} onChange={setLock} />
              <Toggle id="sp-transcripts" label={t("transcriptsVisible")} checked={draft.defaults.transcriptsVisible} onChange={(v) => setDefault("transcriptsVisible", v)} />
            </div>
          </Row>
        </div>
      </Block>

      <Block title={t("safety")}>
        <div className="group">
          <Row title={t("contentFilter")} hint={t("contentFilterHint")} wrap={false}>
            <Toggle id="sp-filter" label={t("contentFilter")} checked={draft.contentFilter} onChange={(v) => set({ contentFilter: v })} />
          </Row>
          <Row title={t("keepActivity")} hint={t("keepActivityHint")} htmlFor="sp-retention">
            <select id="sp-retention" className="select input-sm w-auto max-sm:w-full" value={draft.retentionDays} onChange={(e) => set({ retentionDays: Number(e.target.value) })}>
              {[...new Set([...RETENTION_OPTIONS, draft.retentionDays])].sort((a, b) => a - b).map((d) => <option key={d} value={d}>{fmtRetention(d, ts)}</option>)}
            </select>
          </Row>
        </div>
      </Block>

      <Block title={t("lmsDefaults")} description={t("lmsDefaultsDescription")}>
        <div className="group">
          <Row title={t("defaultLms")} htmlFor="sp-lms">
            <select id="sp-lms" className="select input-sm w-auto max-sm:w-full" value={draft.lms.provider ?? "none"} onChange={(e) => { const v = e.target.value as "none" | "classroom" | "canvas"; set({ lms: { ...draft.lms, provider: v === "none" ? null : v } }); }}>
              <option value="none">{tc("none")}</option>
              <option value="classroom">Google Classroom</option>
              <option value="canvas">Canvas</option>
            </select>
          </Row>
          <Row title={t("passback")} hint={t("passbackHint")} wrap={false}>
            <Toggle id="sp-passback" label={t("passbackToggle")} checked={draft.lms.passback} onChange={(v) => set({ lms: { ...draft.lms, passback: v } })} />
          </Row>
        </div>
      </Block>

      <Block title={t("audit")} description={t("auditDescription")} className="scroll-mt-4"
        action={<button type="button" className="btn btn-ghost btn-sm" onClick={() => void audit.reload()}><LearnGlyph name="retry" className="size-3.5" />{t("refresh")}</button>}>
        {!audit.data ? <LoadState error={audit.error} status={audit.status} onRetry={audit.reload} rows={3} /> : !audit.data.length ? <p className="card p-4 text-sm text-muted">{t("auditEmpty")}</p> : (
          <ol className="group vx-fade" data-testid="school-audit">
            {audit.data.map((e) => {
              const l = auditLine(e, ts);
              return (
                <li key={e.id} className="group-row !items-start" data-testid="audit-entry" data-action={e.action}>
                  <Avatar name={e.actorName ?? "?"} />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm [overflow-wrap:anywhere]"><span className="font-medium">{e.actorName ?? t("someone")}</span> <span className="text-muted">{afterActor(l.detail || l.title, locale)}</span></p>
                    <p className="mt-0.5 text-xs text-faint-text">{l.title}</p>
                  </div>
                  <time className="shrink-0 pt-0.5 text-xs text-faint-text" dateTime={e.at} title={new Date(e.at).toLocaleString(locale)}>{relDay(e.at)}</time>
                </li>
              );
            })}
          </ol>
        )}
      </Block>

      {/* Unsaved changes: a floating bar that stays at the bottom of the page while there is something to save. */}
      <div className={cx("sticky bottom-4 z-30 transition-[opacity,transform] ease-[var(--ease-out)]", patch ? "translate-y-0 opacity-100 duration-[var(--t-3)]" : "pointer-events-none translate-y-3 opacity-0 duration-[var(--t-2)]")} aria-hidden={!patch}>
        <div className="flex items-center justify-between gap-3 rounded-2xl bg-[var(--float)] py-2.5 ps-4 pe-2.5 shadow-[var(--e-2)]">
          <p className="min-w-0 text-sm text-muted">{t("unsaved")}</p>
          <div className="flex shrink-0 gap-2">
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setDraft(policy)} disabled={saving} tabIndex={patch ? 0 : -1}>{t("discard")}</button>
            <button type="button" className="btn btn-primary btn-sm" onClick={save} disabled={!patch || saving} data-testid="save-policy" tabIndex={patch ? 0 : -1}>{saving && <Spinner className="size-3" />}{t("savePolicy")}</button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** "Lock for every class": an option chip that is on while the school locks the field (teachers cannot change it). */
function LockSwitch({ field, value, onChange }: { field: SchoolPolicyField; value: boolean; onChange: (f: SchoolPolicyField, v: boolean) => void }) {
  const t = useT("app.learn.school.policies");
  return (
    <button type="button" role="switch" aria-checked={value} data-on={value} onClick={() => onChange(field, !value)} data-testid={`lock-${field}`} className="chip shrink-0">
      <LearnGlyph name="lock" />{value ? t("locked") : t("lock")}
    </button>
  );
}
