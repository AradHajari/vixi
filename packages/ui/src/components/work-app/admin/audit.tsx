"use client";
// Admin › Audit log: filters, events, detail drawer with the screenshot, export destinations.
import { useEffect, useState } from "react";
import type { AuditEventDto as AuditEvent, AuditExportDto as AuditExport, AuditExportInput, AuditQueryInput as AuditQuery } from "@hermes/client";
import { auditRisk, auditSummary, planLocked, toneOf } from "../work-data";
import { PlanLock } from "../plan-lock";
import { Modal } from "../../ui";
import { useT } from "../../i18n/provider";
import { Glyph } from "../glyphs";
import { Avatar, Btn, Drawer, EmptyState, ErrorState, Field, LoadingRows, Pill, RiskChips, Section, ago, dateTime, useAction, useLoad } from "../kit";
import { useWork } from "../org";

const ACTIONS = [
  ["", "all"], ["approval.*", "approvals"], ["agent.*", "teammates"], ["browser.*", "browser"], ["knowledge.*", "knowledge"],
  ["org.member.*", "members"], ["policy.*", "policies"], ["exposure.*", "exposure"], ["workflow.*", "workflows"], ["kill.*", "kill"], ["org.sso.*", "sso"],
] as const;
/** Control marks a destination that keeps refusing batches `failing` (it retries; the cursor stays put). */
const failing = (status: string) => status === "failing" || status === "error";

export function AuditSection() {
  const t = useT("app.work.admin.audit");
  const { client, can, people, who } = useWork();
  const [filters, setFilters] = useState<AuditQuery>({});
  const [events, setEvents] = useState<AuditEvent[] | null>(null);
  const [cursor, setCursor] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<AuditEvent | null>(null);
  const { busy, run } = useAction();
  const load = async (more = false) => {
    try {
      const r = await client.work.audit({ ...filters, limit: 50, cursor: more ? cursor ?? undefined : undefined });
      setEvents((e) => (more ? [...(e ?? []), ...r.events] : r.events)); setCursor(r.nextCursor); setError(null);
    } catch (e) { setError(e instanceof Error ? e.message : t("loadError")); }
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void load(false); }, [client, filters]);
  const setF = (k: "userId" | "action") => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setFilters((f) => ({ ...f, [k]: e.target.value || undefined }));
  /** Days in the pickers; the API takes ISO date-times (from = start of day, to = end of day, UTC). */
  const setDay = (k: "from" | "to") => (e: React.ChangeEvent<HTMLInputElement>) => setFilters((f) => ({ ...f, [k]: e.target.value ? `${e.target.value}T${k === "from" ? "00:00:00.000" : "23:59:59.999"}Z` : undefined }));

  return (
    <>
      <div className="card p-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_150px_150px]" role="search" aria-label={t("filterLabel")}>
        <label className="min-w-0"><span className="label">{t("who")}</span>
          <select className="select" value={filters.userId ?? ""} onChange={setF("userId")}>
            <option value="">{t("anyone")}</option>
            {Object.entries(people).sort((a, b) => a[1].name.localeCompare(b[1].name)).map(([id, m]) => <option key={id} value={id}>{m.name}{m.kind === "agent" ? t("aiSuffix") : ""}</option>)}
          </select>
        </label>
        <label className="min-w-0"><span className="label">{t("what")}</span>
          <select className="select" value={filters.action ?? ""} onChange={setF("action")}>{ACTIONS.map(([v, l]) => <option key={v} value={v}>{t(`actions.${l}`)}</option>)}</select>
        </label>
        <label className="min-w-0"><span className="label">{t("from")}</span><input className="input" type="date" value={filters.from?.slice(0, 10) ?? ""} onChange={setDay("from")} /></label>
        <label className="min-w-0"><span className="label">{t("to")}</span><input className="input" type="date" value={filters.to?.slice(0, 10) ?? ""} onChange={setDay("to")} /></label>
      </div>

      <Section title={t("events")} className="!mt-6">
        {error && !events ? <ErrorState error={error} onRetry={() => void load(false)} /> : !events ? <LoadingRows n={8} /> : events.length === 0 ? (
          <EmptyState icon="list" title={t("empty.title")}>{t("empty.body")}</EmptyState>
        ) : (
          <>
            <ul className="group">
              {events.map((e) => (
                <li key={e.id}>
                  <button type="button" className="group-row w-full text-start transition-colors hover:bg-[var(--hover)]" data-testid="audit-row" onClick={() => setOpen(e)}>
                    <Avatar name={who(e.userId, "Vixi AI")} agent={people[e.userId ?? ""]?.kind === "agent"} tone={e.userId ? toneOf(e.userId) : undefined} size="sm" />
                    <span className="min-w-0 flex-1">
                      <span className="group-title block !text-fs-14 !font-normal">{auditSummary(e, who)}</span>
                      <span className="group-detail block">
                        <span className="font-mono text-fs-13">{e.action}</span> · <time dateTime={e.at} title={dateTime(e.at)}>{ago(e.at)}</time>
                      </span>
                    </span>
                    <span className="hidden shrink-0 items-center gap-2 sm:flex">
                      {e.evidenceRef && <span className="text-muted" title={t("hasScreenshot")}><Glyph name="image" className="size-4" /><span className="sr-only">{t("hasScreenshot")}</span></span>}
                      {typeof e.meta?.channel === "string" && <Pill>{e.meta.channel}</Pill>}
                    </span>
                    {e.evidenceRef && <span className="text-muted sm:hidden"><Glyph name="image" className="size-4" /></span>}
                    <Glyph name="chevron" className="size-4 shrink-0 text-faint-text" />
                  </button>
                </li>
              ))}
            </ul>
            {cursor && <div className="mt-4 flex justify-center"><Btn busy={busy === "more"} onClick={() => run("more", () => load(true))}>{t("loadMore")}</Btn></div>}
          </>
        )}
      </Section>

      <EventDrawer event={open} onClose={() => setOpen(null)} />
      {can("audit.read") && <Exports />}
    </>
  );
}

const prettyJson = (t: string) => { try { return JSON.stringify(JSON.parse(t), null, 2); } catch { return t; } };

function EventDrawer({ event, onClose }: { event: AuditEvent | null; onClose: () => void }) {
  const t = useT("app.work.admin.audit");
  const { client, who, people } = useWork();
  // Evidence is a screenshot (image) or a workflow step record (JSON, from control's blob store).
  const [img, setImg] = useState<{ url: string | null; error: string | null; text?: string } | null>(null);
  useEffect(() => {
    if (!event?.evidenceRef) { setImg(null); return; }
    let url: string | null = null;
    let live = true;
    setImg({ url: null, error: null });
    client.work.auditEvidence(event.evidenceRef).then(async (b) => {
      if (!b.type.startsWith("image/")) { const text = await b.text(); if (live) setImg({ url: null, error: null, text: prettyJson(text) }); return; }
      url = URL.createObjectURL(b); if (live) setImg({ url, error: null }); else URL.revokeObjectURL(url);
    }, (e) => live && setImg({ url: null, error: e instanceof Error ? e.message : t("evidenceError") }));
    return () => { live = false; if (url) URL.revokeObjectURL(url); };
  }, [client, event, t]);
  return (
    <Drawer open={!!event} onClose={onClose} title={t("drawer.title")} sub={event ? dateTime(event.at) : undefined} testid="audit-drawer">
      {event && (
        <div className="space-y-5">
          <p className="text-fs-15 leading-relaxed">{auditSummary(event, who)}</p>
          <dl className="grid grid-cols-[110px_minmax(0,1fr)] gap-x-3 gap-y-2.5 text-sm">
            <dt className="text-muted">{t("who")}</dt><dd className="flex items-center gap-2"><Avatar name={who(event.userId, "Vixi AI")} agent={people[event.userId ?? ""]?.kind === "agent"} size="sm" />{who(event.userId, "Vixi AI")}{people[event.userId ?? ""]?.kind === "agent" && <Pill tone="accent">{t("drawer.aiTeammate")}</Pill>}</dd>
            {event.onBehalfOf && <><dt className="text-muted">{t("drawer.onBehalfOf")}</dt><dd>{who(event.onBehalfOf)}</dd></>}
            <dt className="text-muted">{t("drawer.action")}</dt><dd className="font-mono text-fs-13">{event.action}</dd>
            <dt className="text-muted">{t("drawer.actor")}</dt><dd className="font-mono text-fs-13 truncate">{event.actor}</dd>
            {event.target && <><dt className="text-muted">{t("drawer.target")}</dt><dd className="font-mono text-fs-13 truncate">{event.target}</dd></>}
            <dt className="text-muted">{t("drawer.eventId")}</dt><dd className="font-mono text-fs-13 truncate">{event.id}</dd>
          </dl>
          {auditRisk(event) && <div><p className="label">{t("drawer.risk")}</p><RiskChips risk={auditRisk(event)!} /></div>}
          {event.evidenceRef && img?.text !== undefined && <div><p className="label">{t("drawer.evidence")}</p><pre className="wk-code" data-testid="audit-evidence">{img.text}</pre></div>}
          {event.evidenceRef && img?.text === undefined && (
            <div>
              <p className="label">{t("drawer.screenshot")}</p>
              <div className="overflow-hidden rounded-2xl border border-border bg-[var(--hover)]" style={{ aspectRatio: "16 / 10" }}>
                {img?.url ? <img src={img.url} alt={t("drawer.screenshotAlt")} className="size-full object-cover object-top" />
                  : img?.error ? <p className="grid size-full place-items-center p-4 text-center text-sm text-muted">{img.error}</p>
                  : <div className="skel size-full !rounded-none" aria-label={t("drawer.loadingScreenshot")} />}
              </div>
            </div>
          )}
          {event.meta && Object.keys(event.meta).length > 0 && <div><p className="label">{t("drawer.details")}</p><pre className="wk-code">{JSON.stringify(event.meta, null, 2)}</pre></div>}
        </div>
      )}
    </Drawer>
  );
}

const KINDS: Array<{ kind: AuditExport["kind"]; fields: Array<{ key: string; secret?: boolean; placeholder?: string; optional?: boolean }> }> = [
  { kind: "s3", fields: [{ key: "endpoint", placeholder: "https://s3.us-east-1.amazonaws.com" }, { key: "bucket", placeholder: "acme-audit" }, { key: "region", placeholder: "us-east-1", optional: true }, { key: "prefix", placeholder: "tavix-audit", optional: true }, { key: "accessKeyId", secret: true }, { key: "secretAccessKey", secret: true }] },
  { kind: "splunk", fields: [{ key: "url", placeholder: "https://splunk.example.com:8088" }, { key: "token", secret: true }, { key: "index", optional: true }] },
  { kind: "datadog", fields: [{ key: "site", placeholder: "datadoghq.com", optional: true }, { key: "apiKey", secret: true }] },
  { kind: "webhook", fields: [{ key: "url", placeholder: "https://" }, { key: "secret", secret: true }] },
];

function Exports() {
  const t = useT("app.work.admin.audit");
  const c = useT("app.common");
  const { client, can, toast, cur } = useWork();
  // Team: audit export starts at Business (control answers 403); a compact plan lock replaces "Add export".
  const locked = planLocked(cur.org.plan, "auditExport");
  const state = useLoad(() => (locked ? Promise.resolve([]) : client.work.auditExports()), [client, locked]);
  const [adding, setAdding] = useState(false);
  const [kind, setKind] = useState<AuditExport["kind"]>("splunk");
  const [cfg, setCfg] = useState<Record<string, string>>({});
  const [err, setErr] = useState<string | null>(null);
  const { busy, run } = useAction();
  const manage = can("policy.manage");
  const def = KINDS.find((k) => k.kind === kind)!;
  const fieldLabel = (k: string, f: string) => t(`exports.fields.${k}.${f}`);
  const close = () => { setAdding(false); setCfg({}); setErr(null); };
  return (
    <Section title={t("exports.title")} sub={t("exports.sub")} action={manage && !locked && <Btn icon="plus" onClick={() => setAdding(true)}>{t("exports.add")}</Btn>}>
      {locked ? <PlanLock feature="auditExport" compact /> : state.error && !state.data ? <ErrorState error={state.error} onRetry={state.reload} /> : !state.data ? <LoadingRows n={2} /> : state.data.length === 0 ? (
        <EmptyState icon="upload" title={t("exports.empty.title")}>{t("exports.empty.body")}</EmptyState>
      ) : (
        <ul className="group">
          {state.data.map((x) => (
            <li key={x.id} className="group-row flex-wrap" data-testid="export-row">
              <span className="tile"><Glyph name="upload" /></span>
              <span className="min-w-0 flex-1 basis-[200px]">
                <span className="group-title block">{t(`exports.labels.${x.kind}`)}</span>
                <span className="group-detail block truncate">{Object.values(x.config).map(String).join(" · ")}</span>
                {x.lastError && <span className="mt-1 block text-fs-13 text-danger">{x.lastError}</span>}
              </span>
              <span className="flex items-center gap-2">
                <Pill tone={x.status === "active" ? "ok" : failing(x.status) ? "bad" : undefined} data-testid="export-status">{x.status === "active" ? (x.lastRunAt ? t("exports.sent", { when: ago(x.lastRunAt) }) : t("exports.waiting")) : failing(x.status) ? t("exports.failing") : t("exports.paused")}</Pill>
                {manage && <Btn kind="ghost" size="sm" busy={busy === x.id} onClick={() => run(x.id, async () => { await client.work.removeAuditExport(x.id); toast(t("exports.stopped", { dest: t(`exports.labels.${x.kind}`) }), "success"); await state.reload(); }, (m) => toast(m, "error"))}>{c("remove")}</Btn>}
              </span>
            </li>
          ))}
        </ul>
      )}
      <Modal open={adding} onClose={close} title={t("exports.add")}
        footer={<><Btn kind="ghost" onClick={close}>{c("cancel")}</Btn><Btn kind="primary" busy={busy === "add"} onClick={() => {
          const missing = def.fields.find((f) => !f.optional && !cfg[f.key]?.trim());
          if (missing) { setErr(t("exports.required", { field: fieldLabel(kind, missing.key) })); return; }
          void run("add", async () => { await client.work.addAuditExport({ kind, config: Object.fromEntries(def.fields.filter((f) => cfg[f.key]?.trim()).map((f) => [f.key, cfg[f.key]!.trim()])) } as AuditExportInput); toast(t("exports.sending", { dest: t(`exports.kinds.${def.kind}`) }), "success"); close(); await state.reload(); }, (m) => setErr(m));
        }}>{t("exports.add")}</Btn></>}>
        <Field label={t("exports.where")} htmlFor="exp-kind">
          <select id="exp-kind" className="select" value={kind} onChange={(e) => { setKind(e.target.value as AuditExport["kind"]); setCfg({}); setErr(null); }}>
            {KINDS.map((k) => <option key={k.kind} value={k.kind}>{t(`exports.kinds.${k.kind}`)}</option>)}
          </select>
        </Field>
        {def.fields.map((f) => (
          <Field key={`${kind}-${f.key}`} label={fieldLabel(kind, f.key)} htmlFor={`exp-${f.key}`}>
            <input id={`exp-${f.key}`} className="input" type={f.secret ? "password" : "text"} placeholder={f.placeholder} value={cfg[f.key] ?? ""} autoComplete="off" spellCheck={false}
              onChange={(e) => setCfg((c) => ({ ...c, [f.key]: e.target.value }))} />
          </Field>
        ))}
        {err && <p className="error-box mt-4" role="alert">{err}</p>}
      </Modal>
    </Section>
  );
}
