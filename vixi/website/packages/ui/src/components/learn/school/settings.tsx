"use client";
// LMS (Classroom domain-wide install, Canvas host + developer key) and Data (retention, export, compliance notes).
import { useState } from "react";
import type { SchoolOverview, SchoolPolicy } from "@hermes/protocol";
import { errorMessage } from "../../../lib/hermes";
import { Spinner } from "../../ui";
import { useApp } from "../../app/app-root";
import { useT } from "../../i18n/provider";
import { LearnGlyph, useEdu } from "../ui";
import { Field, Panel, Pill, downloadText } from "../teach/kit";
import { Block, Row } from "./bits";
import { RETENTION_OPTIONS, fmtRetention, normalizeDomain } from "./logic";

export function LmsTab({ o, onSaved }: { o: SchoolOverview; onSaved: () => void }) {
  const t = useT("app.learn.school.lms");
  const tc = useT("app.common");
  const edu = useEdu();
  const { toast } = useApp();
  const lms = o.policy.lms;
  const [domain, setDomain] = useState(lms.classroomDomain ?? "");
  const [host, setHost] = useState(lms.canvasHost ?? "");
  const [clientId, setClientId] = useState(lms.canvasClientId ?? "");
  const [busy, setBusy] = useState<string | null>(null);

  async function save(which: "classroom" | "canvas") {
    const patch = which === "classroom"
      ? { classroomDomain: domain.trim() ? normalizeDomain(domain) : null }
      : { canvasHost: host.trim() ? normalizeDomain(host) : null, canvasClientId: clientId.trim() || null };
    if ((which === "classroom" && domain.trim() && !patch.classroomDomain) || (which === "canvas" && host.trim() && !("canvasHost" in patch && patch.canvasHost))) {
      toast(t("hostError"), "error");
      return;
    }
    setBusy(which);
    try { await edu.updateSchoolPolicy({ lms: patch }); toast(which === "classroom" ? t("classroomSaved") : t("canvasSaved"), "success"); onSaved(); } catch (e) { toast(errorMessage(e), "error"); } finally { setBusy(null); }
  }

  return (
    <div className="max-w-[var(--page)] space-y-3" data-testid="school-lms">
      <Panel title={<span className="flex items-center gap-3"><Mark c="G" />Google Classroom</span>}
        actions={<Pill tone={o.lms.classroom.domain ? "success" : "neutral"}>{o.lms.classroom.domain ? t("domainSet") : t("notSetUp")}</Pill>}>
        <p className="mb-4 text-sm text-muted [text-wrap:pretty]">{t("classroomIntro")}</p>
        <Field label={t("workspaceDomain")} htmlFor="lms-domain" hint={t("classroomLinked", { count: o.lms.classroom.linkedClasses })}>
          <div className="flex gap-2">
            <input id="lms-domain" className="input min-w-0 flex-1" value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="lakeview.edu" autoCapitalize="off" />
            <button type="button" className="btn btn-secondary btn-lg" disabled={busy === "classroom" || (domain.trim() || null) === lms.classroomDomain} onClick={() => save("classroom")}>{busy === "classroom" && <Spinner className="size-3.5" />}{tc("save")}</button>
          </div>
        </Field>
      </Panel>
      <Panel title={<span className="flex items-center gap-3"><Mark c="C" />Canvas</span>}
        actions={<Pill tone={o.lms.canvas.keyConfigured ? "success" : "neutral"}>{o.lms.canvas.keyConfigured ? t("keySet") : t("noKey")}</Pill>}>
        <p className="mb-4 text-sm text-muted [text-wrap:pretty]">{t("canvasIntro")}</p>
        <div className="space-y-4">
          <Field label={t("canvasHostLabel")} htmlFor="lms-host"><input id="lms-host" className="input" value={host} onChange={(e) => setHost(e.target.value)} placeholder="lakeview.instructure.com" autoCapitalize="off" /></Field>
          <Field label={t("clientIdLabel")} htmlFor="lms-key" hint={t("canvasLinked", { count: o.lms.canvas.linkedClasses })}><input id="lms-key" className="input font-mono" value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder="10000000000123" autoCapitalize="off" /></Field>
          <div className="flex justify-end"><button type="button" className="btn btn-secondary max-sm:w-full" disabled={busy === "canvas" || ((host.trim() || null) === lms.canvasHost && (clientId.trim() || null) === lms.canvasClientId)} onClick={() => save("canvas")}>{busy === "canvas" && <Spinner className="size-3.5" />}{tc("save")}</button></div>
        </div>
      </Panel>
      <p className="px-1 pt-1 text-xs text-faint-text [text-wrap:pretty]">{t("footnote")}</p>
    </div>
  );
}
/** The provider's initial on the neutral icon tile (no brand colours in the console). */
const Mark = ({ c }: { c: string }) => <span aria-hidden className="tile text-sm font-semibold">{c}</span>;

export function DataTab({ o, onSaved }: { o: SchoolOverview; onSaved: (p: SchoolPolicy) => void }) {
  const t = useT("app.learn.school.data");
  const ts = useT("app.learn.school");
  const tc = useT("app.common");
  const edu = useEdu();
  const { toast } = useApp();
  const [days, setDays] = useState(o.policy.retentionDays);
  const [busy, setBusy] = useState<string | null>(null);
  async function saveRetention() {
    setBusy("retention");
    try { onSaved((await edu.updateSchoolPolicy({ retentionDays: days })).policy); toast(t("retentionSaved"), "success"); } catch (e) { toast(errorMessage(e), "error"); } finally { setBusy(null); }
  }
  async function exportAll() {
    setBusy("export");
    try {
      const data = await edu.schoolExport();
      downloadText(`${o.org.slug || "school"}-export-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(data, null, 2), "application/json");
      toast(t("exportDownloaded"), "success");
    } catch (e) { toast(errorMessage(e), "error"); } finally { setBusy(null); }
  }
  return (
    <div className="max-w-[var(--page)] space-y-8" data-testid="school-data">
      <Block title={t("retention")} description={t("retentionDescription")}>
        <div className="group">
          <Row title={t("keepFor")} htmlFor="d-retention">
            <div className="flex items-center gap-2 max-sm:w-full">
              <select id="d-retention" className="select input-sm w-auto max-sm:min-w-0 max-sm:flex-1" value={days} onChange={(e) => setDays(Number(e.target.value))}>
                {[...new Set([...RETENTION_OPTIONS, o.policy.retentionDays])].sort((a, b) => a - b).map((d) => <option key={d} value={d}>{fmtRetention(d, ts)}</option>)}
              </select>
              <button type="button" className="btn btn-secondary" disabled={days === o.policy.retentionDays || busy === "retention"} onClick={saveRetention}>{busy === "retention" && <Spinner className="size-3.5" />}{tc("save")}</button>
            </div>
          </Row>
        </div>
      </Block>
      <Block title={t("export")} description={t("exportDescription")}>
        <button type="button" className="btn btn-primary max-sm:w-full" onClick={exportAll} disabled={busy === "export"} data-testid="school-export">{busy === "export" ? <Spinner className="size-3.5" /> : <LearnGlyph name="download" className="size-4" />}{t("downloadExport")}</button>
      </Block>
      <Block title={t("privacy")}>
        <ul className="group">
          {(["noTraining", "teacherApproves", "under13", "minimum", "deleteOnRequest", "ferpa"] as const).map((k) => <li key={k} className="group-row !items-start text-sm"><LearnGlyph name="check" className="mt-0.5 size-4 shrink-0 text-success" /><span className="min-w-0 [text-wrap:pretty]">{t(`privacyItems.${k}`, { count: o.counts.under13 })}</span></li>)}
        </ul>
      </Block>
    </div>
  );
}
