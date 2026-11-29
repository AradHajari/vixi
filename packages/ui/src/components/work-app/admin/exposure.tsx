"use client";
// Admin › Exposure report: overshared files and channels, each with a one-click fix.
import { useState } from "react";
import type { ExposureFinding } from "@hermes/client";
import { Glyph } from "../glyphs";
import { Btn, BtnLink, EmptyState, ErrorState, LoadingRows, PROVIDER, Pill, Section, ago, useAction, useLoad } from "../kit";
import { exposureTargets } from "../exposure-targets";
import { useT } from "../../i18n/provider";
import { useWork } from "../org";

const SEV: Record<ExposureFinding["severity"], { tone?: "bad" | "warn"; rank: number }> = {
  critical: { tone: "bad", rank: 0 }, high: { tone: "bad", rank: 1 }, medium: { tone: "warn", rank: 2 }, low: { rank: 3 },
};

export function ExposureSection() {
  const t = useT("app.work.admin.exposure");
  const fixText = (r: string | null | undefined) => t(t.has(`fixResult.${r}`) ? `fixResult.${r}` : "fixResult.fixed");
  const { client, toast } = useWork();
  const state = useLoad(async () => {
    // A failed Spaces/sources load surfaces as an error with Retry, never as "add a source".
    const [findings, summary, everySpace] = await Promise.all([client.work.exposureFindings(), client.work.exposureSummary(), client.work.spaces()]);
    // Sources a scanner can read (Drive, Slack, Notion, GitHub) in shared Spaces: the first scan starts from these.
    const spaces = everySpace.filter((x) => x.kind !== "personal");
    const lists = await Promise.all(spaces.map((x) => client.work.sources(x.id)));
    return { findings, summary, targets: exposureTargets(spaces, lists, findings) };
  }, [client]);
  const { busy, run } = useAction();
  const [sev, setSev] = useState<ExposureFinding["severity"] | "all">("all");
  const d = state.data;
  if (state.error && !d) return <ErrorState error={state.error} onRetry={state.reload} />;
  if (!d) return <LoadingRows n={5} />;
  const all = d.findings;
  const sum = d.summary;
  const open = all.filter((f) => f.status === "open" && (sev === "all" || f.severity === sev)).sort((a, b) => SEV[a.severity].rank - SEV[b.severity].rank);
  const closed = all.filter((f) => f.status !== "open");
  const replace = (r: ExposureFinding) => state.setData((x) => ({ ...x!, findings: x!.findings.map((y) => (y.id === r.id ? r : y)) }));
  const refreshSummary = () => client.work.exposureSummary().then((summary) => state.setData((x) => ({ ...x!, summary })), () => undefined);
  const fix = (f: ExposureFinding) => run(f.id, async () => {
    const r = await client.work.fixExposure(f.id);
    replace(r); void refreshSummary();
    toast(t("fixedToast", { result: fixText(r.fixResult), resource: f.detail.resource }), "success");
  }, (m) => toast(m, "error"));
  const ignore = (f: ExposureFinding) => run(`i${f.id}`, async () => {
    const r = await client.work.ignoreExposure(f.id, "Reviewed in Admin › Exposure report");
    replace(r); void refreshSummary();
    toast(t("ignoredToast", { resource: f.detail.resource }));
  }, (m) => toast(m, "error"));
  const { ids: sourceIds, hasUploads, addHref } = d.targets;
  // Nothing scanned yet: no headline claiming a check happened, no all-clear sections.
  const neverScanned = !sum.lastScanAt && all.length === 0;
  // Scans usually run in the background (202 queued): wait until the summary shows a newer scan, up to a minute.
  const scan = () => run("scan", async () => {
    const before = sum.lastScanAt;
    let queued = false;
    for (const id of sourceIds) queued = (await client.work.scanExposure(id)).status === "queued" || queued;
    let s = await client.work.exposureSummary();
    for (let i = 0; queued && s.lastScanAt === before && i < 30; i++) { await new Promise((r) => setTimeout(r, 2000)); s = await client.work.exposureSummary(); }
    await state.reload(); toast(t("scanDone", { open: s.open }), "success");
  }, (m) => toast(m, "error"));

  return (
    <>
      <div className="card p-4" data-testid="exposure-summary">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 flex-1 basis-[240px]">
            <p className="font-medium" data-testid="exposure-headline">{!sum.lastScanAt && !sourceIds.length ? t("noSources.title") : sum.headline}</p>
            {!neverScanned && <p className="text-fs-13 text-muted mt-0.5">{t("counts", { fixed: sum.fixed, ignored: sum.ignored })}{sum.lastScanAt ? ` · ${t("lastScan", { when: ago(sum.lastScanAt) })}` : ""}</p>}
          </div>
          {sourceIds.length > 0 && <Btn icon="scan" busy={busy === "scan"} onClick={() => void scan()}>{sum.lastScanAt ? t("scanAgain") : t("scanNow")}</Btn>}
        </div>
        {sourceIds.length === 0 && (
          <div className="banner mt-4" data-testid="exposure-no-sources">
            <Glyph name="info" />
            <span className="flex-1">{hasUploads ? t("noSources.uploads") : t("noSources.none")}
              <BtnLink href={addHref} kind="primary" size="sm" icon="plus" className="mt-2 flex w-fit">{t("noSources.action")}</BtnLink></span>
          </div>
        )}
        {!neverScanned && <div className="mt-4 flex flex-wrap gap-2" role="radiogroup" aria-label={t("filterSeverity")}>
          {(["all", "critical", "high", "medium", "low"] as const).map((s) => (
            <button key={s} type="button" role="radio" aria-checked={sev === s} onClick={() => setSev(s)} className="wk-choice !gap-0.5 !p-3" data-testid={`sev-${s}`}>
              <span className={`wk-stat-v ${s !== "all" && sum.bySeverity[s] && SEV[s].tone === "bad" ? "text-danger" : ""}`}>{s === "all" ? sum.open : sum.bySeverity[s]}</span>
              <span className="wk-stat-l">{s === "all" ? t("open") : t(`severity.${s}`)}</span>
            </button>
          ))}
        </div>}
        {Object.keys(sum.byProvider).length > 0 && <p className="text-fs-13 text-muted mt-3">{Object.entries(sum.byProvider).map(([p, n]) => `${PROVIDER[p]?.label ?? p}: ${n}`).join(" · ")}</p>}
      </div>

      {!neverScanned && <>
      <Section title={t("top.title")} sub={t("top.sub")}>
        {sum.top.length === 0 ? <EmptyState icon="shieldCheck" title={t("top.empty.title")}>{t("top.empty.body")}</EmptyState> : (
          <ol className="group" data-testid="exposure-top">
            {sum.top.map((f, i) => (
              <li key={f.id} className="group-row">
                <span className="tabular-nums w-5 text-sm text-muted">{i + 1}</span>
                <Pill tone={SEV[f.severity].tone}>{t(`severity.${f.severity}`)}</Pill>
                <span className="min-w-0 flex-1"><span className="group-title block truncate">{f.detail.resource}</span><span className="group-detail block truncate">{t(`kind.${f.kind}`)} · {f.detail.location}</span></span>
              </li>
            ))}
          </ol>
        )}
      </Section>

      <Section title={t("needs.title")} sub={sev === "all" ? t("needs.subAll") : t("needs.subSeverity", { severity: t(`severity.${sev}`).toLowerCase() })}>
        {open.length === 0 ? <EmptyState icon="shieldCheck" title={t("needs.empty.title")}>{sev === "all" ? t("needs.empty.all") : t("needs.empty.severity")}</EmptyState> : (
          <ul className="space-y-3">{open.map((f) => <FindingRow key={f.id} f={f} busy={busy} onFix={() => void fix(f)} onIgnore={() => void ignore(f)} />)}</ul>
        )}
      </Section>
      </>}
      {closed.length > 0 && (
        <Section title={t("closedTitle")}>
          <ul className="space-y-3">{closed.map((f) => <FindingRow key={f.id} f={f} busy={null} onFix={() => undefined} onIgnore={() => undefined} />)}</ul>
        </Section>
      )}
    </>
  );
}

function FindingRow({ f, busy, onFix, onIgnore }: { f: ExposureFinding; busy: string | null; onFix: () => void; onIgnore: () => void }) {
  const t = useT("app.work.admin.exposure");
  const fixText = (r: string | null | undefined) => t(t.has(`fixResult.${r}`) ? `fixResult.${r}` : "fixResult.fixed");
  const p = PROVIDER[f.provider] ?? { label: f.provider, glyph: "doc" };
  return (
    <li className="card p-4" data-testid="finding">
      <div className="flex flex-wrap items-start gap-3">
        <span className="tile"><Glyph name={p.glyph} /></span>
        <div className="min-w-0 flex-1 basis-[220px]">
          <div className="flex flex-wrap items-center gap-2">
            <Pill tone={f.status === "fixed" ? undefined : SEV[f.severity].tone}>{t(`severity.${f.severity}`)}</Pill>
            <span className="text-xs text-muted">{t(`kind.${f.kind}`)}</span>
          </div>
          <p className="group-title mt-1.5">{f.detail.resource}</p>
          <p className="group-detail">{p.label} · {f.detail.location}</p>
          <p className="mt-2 text-sm">{f.detail.description}</p>
          <p className="mt-1 text-xs text-faint-text">{f.detail.owner ? `${t("owner", { name: f.detail.owner })} · ` : ""}{t("found", { when: ago(f.foundAt) })}</p>
        </div>
        {/* Same slot for the button and the result: no jump when it flips. */}
        <div className="flex min-h-10 w-full items-center justify-end sm:w-auto">
          {f.status === "fixed"
            ? <Pill tone="ok" icon="check" className="!h-8 !px-3 !text-fs-13" data-testid="finding-fixed">{fixText(f.fixResult)}{f.fixedAt ? ` ${ago(f.fixedAt)}` : ""}</Pill>
            : f.status === "ignored"
              ? <Pill className="!h-8 !px-3 !text-fs-13" data-testid="finding-ignored">{t("ignored")}{f.ignoredAt ? ` ${ago(f.ignoredAt)}` : ""}</Pill>
              : <div className="flex gap-1.5"><Btn kind="ghost" size="sm" busy={busy === `i${f.id}`} disabled={!!busy} onClick={onIgnore}>{t("ignore")}</Btn><Btn kind="primary" size="sm" busy={busy === f.id} disabled={!!busy} onClick={onFix}>{t("fix", { fix: f.detail.fix })}</Btn></div>}
        </div>
      </div>
    </li>
  );
}
