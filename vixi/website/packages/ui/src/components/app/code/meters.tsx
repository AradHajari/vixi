"use client";
// Token meter and the usage meter slot. Never invents a number:
// a window without data says "Not reported".
import { useRef, useState } from "react";
import { useT } from "../../i18n/provider";
import { tokenLabel, tokenLevel } from "./logic";
import type { TokenMeterData, UsageEntry } from "./types";
import { AgentMark } from "./projects-panel";
import "./code.css";

/** Details that open on hover, keyboard focus or a tap. A tap also focuses, so the click that follows must not close them again. */
function usePeek() {
  const [open, setOpen] = useState(false);
  const shownAt = useRef(0);
  const show = () => { if (!open) shownAt.current = Date.now(); setOpen(true); };
  const hide = () => setOpen(false);
  const toggle = () => { if (Date.now() - shownAt.current > 400) setOpen((v) => !v); };
  return { open, show, hide, toggle };
}

export function TokenMeter({ data, compact }: { data: TokenMeterData; compact?: boolean }) {
  const t = useT("app.code.tokens");
  const { open, show, hide, toggle } = usePeek();
  const f = data.limit > 0 ? Math.min(1, data.used / data.limit) : 0;
  const C = 2 * Math.PI * 7;
  const level = tokenLevel(data);
  const pin = data.limit > 0 ? ((data.pinned ?? 0) / data.limit) * 100 : 0;
  return (
    <span className="tm" data-level={level} onMouseLeave={hide}>
      <button className="ss-i chip-reveal" aria-expanded={open} aria-label={t("label", { used: tokenLabel(data.used), limit: tokenLabel(data.limit) })} onClick={toggle} onMouseEnter={show} onFocus={show} onBlur={hide}>
        <svg className="tm-ring" viewBox="0 0 18 18" aria-hidden><circle className="bg" cx="9" cy="9" r="7" /><circle className="fg" cx="9" cy="9" r="7" strokeDasharray={C} strokeDashoffset={C * (1 - f)} /></svg>
        <span className="chip-label"><span>{compact ? `${Math.round(f * 100)}%` : `${tokenLabel(data.used)} / ${tokenLabel(data.limit)}`}</span></span>
      </button>
      {open && (
        <div className="tm-pop card-raised vx-pop" role="tooltip">
          <b>{t("title")}</b>
          <div className="tm-bar" aria-hidden><i className="pin" style={{ width: `${pin}%` }} /><i style={{ width: `${Math.max(0, f * 100 - pin)}%` }} /></div>
          <span>{t("detail", { used: tokenLabel(data.used), limit: tokenLabel(data.limit), pct: Math.round(f * 100) })}</span>
          {data.cached ? <span className="tm-dropped">{t("cached", { n: tokenLabel(data.cached) })}</span> : null}
          {data.pinned ? <span className="tm-dropped">{t("pinned", { n: tokenLabel(data.pinned) })}</span> : null}
          {data.dropped ? <span className="tm-dropped"><b>{t("compacted")}</b> {data.dropped}</span> : level !== "ok" ? <span className="tm-dropped">{t("willCompact")}</span> : null}
        </div>
      )}
    </span>
  );
}

function resetIn(iso: string | null, now = Date.now()): string {
  if (!iso) return "";
  const m = Math.max(0, Math.round((Date.parse(iso) - now) / 60000));
  if (m < 60) return `${m}m`;
  if (m < 60 * 24) return `${Math.floor(m / 60)}h ${m % 60}m`;
  return `${Math.floor(m / 1440)}d ${Math.round((m % 1440) / 60)}h`;
}

/** One agent in the bar: its mark and the share left; the name and every window open on hover, keyboard focus or a tap. */
function UsageItem({ e }: { e: UsageEntry }) {
  const t = useT("app.code.usage");
  const { open, show, hide, toggle } = usePeek();
  const w = e.windows.filter((x) => x.usedPct !== null).sort((a, b) => (b.usedPct ?? 0) - (a.usedPct ?? 0))[0];
  const left = w ? 100 - (w.usedPct ?? 0) : null;
  const mark = e.agent === "vixi" || e.agent === "byok" ? null : <AgentMark agent={e.agent} title={false} />;
  return (
    <span className="um-i" data-low={left !== null && left < 20 ? "" : undefined} onMouseLeave={hide}>
      {/* No mark to stand for it (Vixi, your own key): the name stays open. */}
      <button type="button" className="chip chip-reveal um-b" aria-expanded={open} data-open={mark ? undefined : true} onClick={toggle} onMouseEnter={show} onFocus={show} onBlur={hide}>
        {mark}
        <span className="chip-label"><span>{e.name}</span></span>
        <span className="um-n">{left === null ? <em>{t("notReported")}</em> : <>{left}%{w?.resetsAt && <em>{resetIn(w.resetsAt)}</em>}</>}</span>
      </button>
      {open && (
        <span className="um-pop vx-pop" role="tooltip">
          <b>{e.name}</b>
          {e.windows.length
            ? e.windows.map((x) => <span key={x.label}>{x.label}: {x.usedPct === null ? t("notReported") : `${100 - x.usedPct}%`}{x.resetsAt ? ` · ${t("resets", { in: resetIn(x.resetsAt) })}` : ""}</span>)
            : <span>{t("notReported")}</span>}
        </span>
      )}
    </span>
  );
}

/** The compact "Remaining" bar (Orca's footer): one item per connected agent with its tightest window. */
export function UsageMeter({ entries }: { entries: UsageEntry[] | null }) {
  const t = useT("app.code.usage");
  if (entries === null) return <div className="um" aria-busy="true">{t("loading")}</div>;
  if (!entries.length) return null;
  return (
    <div className="um" role="group" aria-label={t("label")}>
      <span>{t("remaining")}</span>
      {entries.map((e) => <UsageItem key={e.agent} e={e} />)}
    </div>
  );
}
