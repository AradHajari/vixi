"use client";
// Settings → Usage (docs/BILLING.md "Usage and cost"): the signed-in person's cost by kind of work, per day, per chat /
// automation and per model tier, with a detail table and CSV export. People with `usage.read` in an organization switch
// to the organization view: the same breakdown for everyone, one line per member, and a member opens their own view.
// One accent hue throughout (magnitude only); kinds of work and tiers are labelled rows, never colour-coded.
import { isSelfHosted } from "../../../lib/edition";
import { allTokens } from "../../../lib/usage-totals";
import { useCallback, useEffect, useMemo, useState } from "react";
import { UNMETERED_CATEGORIES, USAGE_RANGES, type PlanUsage, type OrgUsageMember, type OrgUsageSummary, type UsageItem, type UsageRange, type UsageSummary, type UsageTopItem } from "@hermes/protocol";
import { errorMessage } from "../../../lib/hermes";
import { relativeTime } from "../../../lib/format";
import { saveBlob } from "../../../lib/save-blob";
import { useLocale, useT } from "../../i18n/provider";
import Link from "../../../platform/router";
import { ErrorBox, Skeleton, Spinner, cx } from "../../ui";
import { useApp } from "../app-root";
import { Icon } from "../icons";
import { BackLink, Meter, Rows, RowsSkeleton, Section, Seg } from "../pages-ui";
import "../money.css";
import { useOrgState } from "../../work-app/org";
import { changePct, compact, formatCost, niceMax, usageCsv } from "./usage-logic";

type Scope = "me" | "org";
type Member = Omit<OrgUsageMember, "cost" | "requests" | "share" | "byCategory">;

const tz = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch { return "UTC"; } };
const dayLabel = (date: string, locale: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString(locale, { month: "short", day: "numeric", timeZone: "UTC" });

export function UsageSection() {
  const t = useT("app.usage");
  const locale = useLocale();
  const { client } = useApp();
  const org = useOrgState();
  const canOrg = !!org.cur?.permissions?.includes("usage.read");
  const [scope, setScope] = useState<Scope>("me");
  const [range, setRange] = useState<UsageRange>("period");
  const [member, setMember] = useState<Member | null>(null);
  const [data, setData] = useState<UsageSummary | OrgUsageSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const inOrg = scope === "org" && canOrg;
  // Today's allowance (amount left, when it resets, what counts). Older servers do not answer: the card simply does not show.
  const [allowance, setAllowance] = useState<PlanUsage | null>(null);
  useEffect(() => { let live = true; client.planUsage().then((u) => { if (live) setAllowance(u); }, () => undefined); return () => { live = false; }; }, [client]);

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    const q = { range, tz: tz() };
    try {
      setData(inOrg ? (member ? await client.orgMemberUsage(member.userId, q) : await client.orgUsageSummary(q)) : await client.usageSummary(q));
    } catch (e) { setError(errorMessage(e)); }
    finally { setLoading(false); }
  }, [client, range, inOrg, member]);
  useEffect(() => { void load(); }, [load]);

  const money = useCallback((n: number) => formatCost(n, data?.currency ?? "CAD", locale), [data?.currency, locale]);
  const members = data && "members" in data && !member ? data.members : null;

  return (
    <Section id="usage" title={t("title")} description={t("description")}>
      {!inOrg && allowance && allowance.fraction !== null && <Allowance u={allowance} />}
      <div className="mn-controls" data-testid="usage-controls">
        {canOrg && (
          <Seg<Scope> hug label={t("scope.label")} value={scope} onChange={(s) => { setScope(s); setMember(null); }}
            options={[{ value: "me", label: t("scope.me"), icon: "user" }, { value: "org", label: t("scope.org"), icon: "people" }]} />
        )}
        <label className="sr-only" htmlFor="usage-range">{t("range.label")}</label>
        <select id="usage-range" className="select input-sm" value={range} onChange={(e) => setRange(e.target.value as UsageRange)} data-testid="usage-range">
          {USAGE_RANGES.map((r) => <option key={r} value={r}>{t(`range.${r}`)}</option>)}
        </select>
        <span className="ms-auto max-sm:ms-0"><ExportButton range={range} inOrg={inOrg} member={member} members={data && "members" in data ? data.members : null} /></span>
      </div>

      {member && (
        <div className="mb-3 flex flex-wrap items-center gap-x-3 vx-fade" data-testid="usage-member">
          <BackLink onClick={() => setMember(null)}>{t("members.back")}</BackLink>
          <span className="text-fs-14 font-medium">{t("members.viewing", { name: member.name })}</span>
        </div>
      )}

      {error ? <ErrorBox onRetry={() => void load()} retryLabel={t("retry")}>{t("error")} {error}</ErrorBox>
        : !data ? <div className="pg-stack"><Skeleton className="h-[76px] w-full rounded-[16px]" /><Skeleton className="h-[212px] w-full rounded-[16px]" /><RowsSkeleton rows={3} /></div>
        : (
          <div className="pg-stack mn-loading vx-fade" aria-busy={loading} data-testid="usage">
            <Kpis data={data} money={money} />
            <div className="card mn-pad"><DailyChart data={data} money={money} /></div>
            <div className="mn-two">
              <div className="card mn-pad"><Breakdown title={t("byType.title")} rows={data.byCategory.map((c) => ({ key: c.key, label: t(`category.${c.key}`), cost: c.cost, share: c.share, muted: c.cost === 0 && UNMETERED_CATEGORIES.includes(c.key) }))} money={money} testid="usage-by-type" /></div>
              <div className="card mn-pad">
                {data.byTier.length ? <Breakdown title={t("byTier.title")} rows={data.byTier.map((c) => ({ key: c.key, label: t(`tier.${c.key}`), cost: c.cost, share: c.share }))} money={money} testid="usage-by-tier" />
                  : <><h3 className="mn-card-title">{t("byTier.title")}</h3><p className="mt-2 text-fs-14 text-muted">{t("byTier.none")}</p></>}
              </div>
            </div>
            {members && <MemberList members={members} money={money} onOpen={(m) => setMember(m)} />}
            <div className="mn-two">
              <div className="card mn-pad"><TopList title={t("top.chats")} items={data.top.chats} money={money} testid="usage-top-chats" /></div>
              <div className="card mn-pad"><TopList title={t("top.automations")} items={data.top.automations} money={money} testid="usage-top-automations" /></div>
            </div>
            <DetailTable range={range} inOrg={inOrg} member={member} members={data && "members" in data ? data.members : null} money={money} reloadKey={data.range.from + data.range.to + (data.syncedAt ?? "")} />
            {(data.syncedAt || data.unmetered.length > 0) && (
              <p className="pg-section-note">
                {data.syncedAt && <>{t("updated", { when: relativeTime(data.syncedAt) })} </>}
                {data.unmetered.length > 0 && t("notMeteredNote")}
              </p>
            )}
          </div>
        )}
    </Section>
  );
}

/**
 * Today's allowance (S7): the real amount left of the plan's daily allowance in the money the rest of Usage shows, a thin
 * meter, the local time it resets (00:00 UTC) and what counts. Older servers send no amounts: then percent only.
 */
function Allowance({ u }: { u: PlanUsage }) {
  const t = useT("app.usage.allowance");
  const locale = useLocale();
  const used = u.fraction ?? 0;
  const left = Math.max(0, Math.round((1 - used) * 100));
  const d = u.display;
  // Whole cents here ("CA$0.68 of CA$0.71 left"): an allowance reads as a budget, not a per-call cost.
  const money = (n: number) => centsMoney(n, d?.currency ?? "USD", locale);
  const reset = resetLabel(u.resetsAt, locale);
  const headline = d ? (u.reached ? t("reachedAmount", { limit: money(d.limit) }) : t("amountLeft", { left: money(d.left), limit: money(d.limit) }))
    : u.reached ? t("reached") : t("left", { pct: left });
  return (
    <div className="card mn-pad mb-3" data-testid="usage-allowance">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <div className="min-w-0">
          <p className="text-fs-13 text-muted">{t("title")}</p>
          <p className="mn-allow-num" data-testid="usage-allowance-left">{headline}</p>
        </div>
        <p className="text-fs-13 text-muted" data-testid="usage-allowance-reset">{reset ? t("resetsAt", reset) : t("resetsDaily")}</p>
      </div>
      <Meter className="mt-3" value={used} label={t("title")} tone={u.reached ? "danger" : used >= 0.85 ? "warn" : undefined} />
      {d && !u.reached && <p className="mt-2 text-fs-13 text-muted mn-bar-num" data-testid="usage-allowance-used">{t("usedToday", { pct: left, used: money(d.used) })}</p>}
      <p className="mt-3 text-fs-13 text-muted" data-testid="usage-allowance-counts">
        {t("counts")} {t("notCounted")}
        {u.upgradeTo && !isSelfHosted() && <> <Link href="/app/billing#plans" className="link">{t("upgrade")}</Link></>}
      </p>
    </div>
  );
}

function centsMoney(n: number, currency: string, locale: string): string {
  let s: string;
  try { s = new Intl.NumberFormat(locale, { style: "currency", currency, minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n); }
  catch { s = formatCost(n, currency, locale); }
  // In a right-to-left sentence the bidi algorithm pulled "$" off "CA$" ("$CA 0.68" in Arabic): keep the amount one
  // left-to-right unit (LRI … PDI) so it reads "0.68 CA$" exactly as Intl wrote it.
  return RTL.test(locale) ? `\u2066${s}\u2069` : s;
}
const RTL = /^(ar|he|fa|ur)(-|$)/i;

/** "7:00 PM" + "in 3 hours" in the viewer's locale and time zone, or null when the server sent no reset time. */
function resetLabel(resetsAt: string | null, locale: string): { time: string; relative: string } | null {
  const at = resetsAt ? new Date(resetsAt).getTime() : NaN;
  if (!Number.isFinite(at)) return null;
  try {
    const ms = Math.max(0, at - Date.now());
    const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
    const relative = ms < 3_600_000 ? rtf.format(Math.max(1, Math.ceil(ms / 60_000)), "minute") : rtf.format(Math.round(ms / 3_600_000), "hour");
    return { time: new Date(at).toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" }), relative };
  } catch { return null; }
}

function Kpis({ data, money }: { data: UsageSummary; money: (n: number) => string }) {
  const t = useT("app.usage");
  const locale = useLocale();
  const pct = changePct(data.totals.cost, data.previous.cost);
  const vs = pct === null ? t("kpi.noPrev") : pct > 0 ? t("kpi.up", { pct }) : pct < 0 ? t("kpi.down", { pct: -pct }) : t("kpi.same");
  const tiles: Array<[string, string, string | null]> = [
    [t("kpi.total"), money(data.totals.cost), vs],
    [t("kpi.requests"), compact(data.totals.requests, locale), null],
    [t("kpi.tokens"), compact(allTokens(data.totals), locale), null],
    [t("kpi.images"), compact(data.totals.units, locale), null],
  ];
  return (
    <dl className="mn-stats" data-wrap="true" style={{ ["--n" as string]: 4 }} data-testid="usage-kpis">
      {tiles.map(([label, value, sub], i) => (
        <div key={label} className="mn-stat">
          <dt>{label}</dt>
          <dd data-testid={i === 0 ? "usage-total" : undefined}>{value}</dd>
          {sub && <dd className="mn-stat-sub">{sub}</dd>}
        </div>
      ))}
    </dl>
  );
}

function DailyChart({ data, money }: { data: UsageSummary; money: (n: number) => string }) {
  const t = useT("app.usage");
  const locale = useLocale();
  const [hover, setHover] = useState<number | null>(null);
  const days = data.daily;
  const peak = Math.max(0, ...days.map((d) => d.cost));
  const top = niceMax(peak);
  const W = 640, H = 132, gap = days.length > 60 ? 1 : 2;
  const bw = Math.max(1, (W - gap * (days.length - 1)) / Math.max(1, days.length));
  const h = hover !== null ? days[hover] : null;
  return (
    <figure data-testid="usage-daily">
      <figcaption className="flex flex-wrap items-baseline justify-between gap-x-3">
        <span className="mn-card-title">{t("daily.title")}</span>
        <span aria-live="polite" className="text-fs-13 tabular-nums text-muted">
          {h ? t("daily.hover", { date: dayLabel(h.date, locale), cost: money(h.cost), requests: h.requests }) : peak > 0 ? t("daily.peak", { cost: money(peak) }) : ""}
        </span>
      </figcaption>
      {data.totals.cost === 0 && data.totals.requests === 0 ? <p className="py-8 text-center text-fs-14 text-muted">{t("daily.none")}</p> : (
        <>
          <div className="mn-chart" data-hover={hover !== null}>
            <span className="mn-chart-top">{money(top)}</span>
            <svg viewBox={`0 0 ${W} ${H + 1}`} preserveAspectRatio="none" role="img"
              aria-label={t("daily.chartLabel", { days: days.length, total: money(data.totals.cost) })} onMouseLeave={() => setHover(null)}>
              <line x1={0} x2={W} y1={H / 2} y2={H / 2} stroke="var(--border)" strokeWidth={1} strokeDasharray="2 4" vectorEffect="non-scaling-stroke" />
              <line x1={0} x2={W} y1={H} y2={H} stroke="var(--border)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
              {days.map((d, i) => {
                const bh = d.cost > 0 ? Math.max(3, (d.cost / top) * (H - 18)) : 0;
                // Thin marks: a bar never grows past 20 units, it sits in the middle of its day.
                const w = Math.min(bw, 20);
                const x = i * (bw + gap) + (bw - w) / 2;
                const r = Math.min(4, w / 2, bh / 2);
                return (
                  <g key={d.date} onMouseEnter={() => setHover(i)} onTouchStart={() => setHover(i)}>
                    <rect x={i * (bw + gap) - gap / 2} y={0} width={bw + gap} height={H} fill="transparent" />
                    {bh > 0 && <path className="mn-chart-bar" data-on={hover === i} d={`M${x},${H} v${-(bh - r)} q0,${-r} ${r},${-r} h${Math.max(0, w - 2 * r)} q${r},0 ${r},${r} v${bh - r} z`} />}
                  </g>
                );
              })}
            </svg>
          </div>
          <div className="mn-chart-axis" aria-hidden>
            <span>{days[0] ? dayLabel(days[0].date, locale) : ""}</span>
            <span>{data.range.key === "last_month" && days.at(-1) ? dayLabel(days.at(-1)!.date, locale) : t("daily.today")}</span>
          </div>
        </>
      )}
    </figure>
  );
}

function Breakdown({ title, rows, money, testid }: { title: string; rows: Array<{ key: string; label: string; cost: number; share: number; muted?: boolean }>; money: (n: number) => string; testid: string }) {
  const t = useT("app.usage");
  const max = Math.max(0, ...rows.map((r) => r.cost));
  return (
    <div data-testid={testid}>
      <h3 className="mn-card-title">{title}</h3>
      <ul className="mn-bars">
        {rows.map((r) => (
          <li key={r.key} className="mn-bar" data-testid={`${testid}-${r.key}`}>
            <span className={cx("truncate", r.muted && "text-muted")}>{r.label}</span>
            <span className="mn-bar-num">
              {r.muted ? <span className="badge">{t("byType.notMetered")}</span> : <>{money(r.cost)}{r.share > 0 && <span className="mn-bar-pct">{Math.round(r.share * 100)}%</span>}</>}
            </span>
            <Meter value={max > 0 ? r.cost / max : 0} label={r.label} />
          </li>
        ))}
      </ul>
    </div>
  );
}

function TopList({ title, items, money, testid }: { title: string; items: UsageTopItem[]; money: (n: number) => string; testid: string }) {
  const t = useT("app.usage");
  return (
    <div data-testid={testid}>
      <h3 className="mn-card-title">{title}</h3>
      {items.length === 0 ? <p className="mt-2 text-fs-14 text-muted">{t("top.none")}</p> : (
        <ol className="mn-top">
          {items.map((i) => (
            <li key={`${i.kind}:${i.id}`}>
              <span className="min-w-0 flex-1 truncate">{i.title ?? (i.kind === "automation" ? t("top.untitledAutomation") : t("top.untitled"))}</span>
              <span className="shrink-0 text-fs-13 text-muted">{t("top.requests", { count: i.requests })}</span>
              <span className="shrink-0 tabular-nums">{money(i.cost)}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function MemberList({ members, money, onOpen }: { members: OrgUsageMember[]; money: (n: number) => string; onOpen: (m: Member) => void }) {
  const t = useT("app.usage");
  const max = Math.max(0, ...members.map((m) => m.cost));
  return (
    <div data-testid="usage-members">
      <div className="px-1 pb-2 pt-1">
        <h3 className="mn-card-title">{t("members.title")}</h3>
        <p className="text-fs-13 text-muted">{t("members.description")}</p>
      </div>
      <Rows>
        {members.map((m) => (
          <button key={m.userId} type="button" className="group-row" onClick={() => onOpen({ userId: m.userId, name: m.name, email: m.email, kind: m.kind, role: m.role })} data-testid={`usage-member-${m.userId}`}>
            <span className="pg-row-text">
              <span className="flex items-center gap-2">
                <span className="group-title truncate">{m.name}</span>
                {m.kind === "teammate" && <span className="badge shrink-0">{t("members.teammate")}</span>}
              </span>
              <Meter className="mt-2 !h-1" value={max > 0 ? m.cost / max : 0} label={m.name} />
            </span>
            <span className="shrink-0 text-end">
              <span className="block text-fs-14 tabular-nums">{money(m.cost)}</span>
              <span className="block text-fs-12 text-muted">{t("members.share", { pct: Math.round(m.share * 100) })}</span>
            </span>
            <Icon name="chevron-right" className="pg-row-chev" />
          </button>
        ))}
      </Rows>
    </div>
  );
}

/** Loads detail lines (all pages, up to 20k) for the table and the export. */
function useItemLoader(range: UsageRange, inOrg: boolean, member: Member | null) {
  const { client } = useApp();
  return useCallback(async (cursor: string | null, limit: number) => {
    const q = { range, tz: tz(), cursor, limit };
    return inOrg ? client.orgUsageItems({ ...q, member: member?.userId }) : client.usageItems(q);
  }, [client, range, inOrg, member]);
}

function useCsvLabels(members: OrgUsageMember[] | null, inOrg: boolean) {
  const t = useT("app.usage");
  return useMemo(() => {
    const names = new Map((members ?? []).map((m) => [m.userId, m.name]));
    const col = (k: string) => t(`detail.col.${k}`);
    return {
      headers: { date: col("date"), member: col("member"), type: col("type"), item: col("item"), tier: col("tier"), requests: col("requests"), inputTokens: col("inputTokens"), outputTokens: col("outputTokens"), cacheRead: col("cacheRead"), cacheWrite: col("cacheWrite"), units: col("units"), cost: col("cost") },
      category: (c: UsageItem["category"]) => t(`category.${c}`),
      tier: (x: UsageItem["tier"]) => t(`tier.${x}`),
      item: (i: UsageItem) => itemLabel(i, t),
      ...(inOrg ? { member: (u: string | undefined) => (u ? names.get(u) ?? u : "") } : {}),
    };
  }, [members, inOrg, t]);
}

function itemLabel(i: UsageItem, t: ReturnType<typeof useT>): string {
  if (i.ref.kind === "helpers") return i.ref.title ? t("detail.helpers", { title: i.ref.title }) : t("detail.helpersUntitled");
  if (i.ref.kind === "automation") return i.ref.title ?? t("top.untitledAutomation");
  if (i.ref.kind === "chat") return i.ref.title ?? t("top.untitled");
  return t("detail.noItem");
}

function ExportButton({ range, inOrg, member, members }: { range: UsageRange; inOrg: boolean; member: Member | null; members: OrgUsageMember[] | null }) {
  const t = useT("app.usage");
  const load = useItemLoader(range, inOrg, member);
  const labels = useCsvLabels(members, inOrg);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      const all: UsageItem[] = [];
      let cursor: string | null = null; let currency = "CAD";
      do { const page = await load(cursor, 1000); all.push(...page.items); currency = page.currency; cursor = page.nextCursor; } while (cursor && all.length < 20_000);
      const who = member ? `-${member.name.replace(/[^\p{L}\p{N}]+/gu, "-").toLowerCase()}` : inOrg ? "-organization" : "";
      await saveBlob(`vixi-usage${who}-${range}.csv`, new Blob([`﻿${usageCsv(all, currency, labels)}`], { type: "text/csv;charset=utf-8" }));
    } finally { setBusy(false); }
  };
  return (
    <button type="button" className="btn btn-secondary" onClick={() => void run()} disabled={busy} data-testid="usage-export">
      {busy ? <Spinner /> : <Icon name="download" className="size-4" />}{t("detail.export")}
    </button>
  );
}

function DetailTable({ range, inOrg, member, members, money, reloadKey }: { range: UsageRange; inOrg: boolean; member: Member | null; members: OrgUsageMember[] | null; money: (n: number) => string; reloadKey: string }) {
  const t = useT("app.usage");
  const locale = useLocale();
  const load = useItemLoader(range, inOrg, member);
  const labels = useCsvLabels(members, inOrg);
  const [rows, setRows] = useState<UsageItem[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  useEffect(() => { setRows(null); setNext(null); }, [load, reloadKey]);
  useEffect(() => {
    if (!open || rows) return;
    let live = true;
    setBusy(true);
    load(null, 100).then((p) => { if (live) { setRows(p.items); setNext(p.nextCursor); } }).catch(() => { if (live) setRows([]); }).finally(() => { if (live) setBusy(false); });
    return () => { live = false; };
  }, [open, rows, load]);
  const more = async () => {
    if (!next) return;
    setBusy(true);
    try { const p = await load(next, 100); setRows((r) => [...(r ?? []), ...p.items]); setNext(p.nextCursor); } finally { setBusy(false); }
  };
  const showMember = inOrg && !member;
  return (
    <div className="group" data-testid="usage-detail">
      <button type="button" className="mn-fold" aria-expanded={open} onClick={() => setOpen((o) => !o)} data-testid="usage-detail-toggle">
        <span aria-hidden className="tile"><Icon name="table" /></span>
        <span className="pg-row-text">
          <span className="group-title">{t("detail.title")}</span>
          <span className="group-detail">{t("detail.description")}</span>
        </span>
        <Icon name="chevron-down" />
      </button>
      <div className="vx-collapse" data-open={open}>
        <div>
          {open && (
            <div className="mn-fold-body">
              {!rows ? <div className="mn-pad"><Skeleton className="h-28 w-full" /></div> : rows.length === 0 ? <p className="mn-pad text-fs-14 text-muted">{t("detail.empty")}</p> : (
                <>
                  <table className="table">
                    <thead>
                      <tr>
                        <th>{labels.headers.date}</th>
                        {showMember && <th>{labels.headers.member}</th>}
                        <th>{labels.headers.type}</th>
                        <th>{labels.headers.item}</th>
                        <th>{labels.headers.tier}</th>
                        <th className="num">{labels.headers.requests}</th>
                        <th className="num">{t("kpi.tokens")}</th>
                        <th className="num">{labels.headers.cost}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((r, i) => (
                        <tr key={i}>
                          <td className="whitespace-nowrap">{dayLabel(r.date, locale)}</td>
                          {showMember && <td className="mn-cell-clip">{labels.member?.(r.userId)}</td>}
                          <td className="whitespace-nowrap">{labels.category(r.category)}</td>
                          <td className="mn-cell-clip">{labels.item(r)}</td>
                          <td className="whitespace-nowrap">{labels.tier(r.tier)}</td>
                          <td className="num">{compact(r.requests, locale)}</td>
                          <td className="num">{compact(r.inputTokens + r.outputTokens + r.cacheReadTokens + r.cacheWriteTokens, locale)}</td>
                          <td className="num">{money(r.cost)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {next && <div className="mn-pad border-t border-border"><button type="button" className="btn btn-secondary btn-sm" onClick={() => void more()} disabled={busy}>{busy && <Spinner />}{t("detail.more")}</button></div>}
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
