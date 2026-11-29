"use client";
// The newer catalogue nodes: numbers (stat, meter, price_breakdown), layout (tabs, accordion, columns, grid), content
// (callout, quote, code, link, gallery, media, avatar_list, steps_guide) and two inputs (checklist, calendar_slots).
// Same rules as nodes.tsx: system primitives only, 44 px rows, nothing scrolls vertically inside the card.
import { useEffect, useId, useMemo, useRef, useState, type CSSProperties } from "react";
import type { UiNode } from "@hermes/protocol";
import { useT } from "../../../i18n/provider";
import { Modal, copyText, cx } from "../../../ui";
import { ImageViewer } from "../../files-ui";
import { Markdown } from "../../markdown";
import { ToolGlyph, UiGlyph } from "../tool-icons";
import { useCard } from "./card-context";
import { DrawnCheck, LcIcon, Ring } from "./icons";
import { useHeightTween } from "./motion";
import { Img, Nodes, Seg, Src, Tick } from "./nodes";

type N<T extends UiNode["type"]> = Extract<UiNode, { type: T }>;

// ── Numbers ───────────────────────────────────────────────────────────────────
const deltaDir = (d: string) => (/^\s*\+/.test(d) ? "up" : /^\s*[-−–]/.test(d) ? "down" : "flat");

export function Stat({ n }: { n: N<"stat"> }) {
  return (
    <dl className="lc-stats" data-n={n.items.length} data-testid="live-stat">
      {n.items.map((it, i) => (
        <div key={it.id ?? i} className="lc-stat">
          <dt>{it.label}</dt>
          <dd>
            {/* A new value fades in where the old one was. */}
            <span key={it.value} className="lc-stat-value vx-fade">{it.value}</span>
            {it.delta && <span key={it.delta} className="lc-delta vx-fade" data-tone={it.tone ?? "neutral"}><LcIcon name={deltaDir(it.delta)} className="size-3.5" strokeWidth={2.2} />{it.delta.replace(/^\s*[+\-−–]\s*/, "")}</span>}
            {it.detail && <span className="lc-item-detail">{it.detail}</span>}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function Meter({ n }: { n: N<"meter"> }) {
  const max = n.max ?? 100;
  const frac = Math.max(0, Math.min(1, n.value / max));
  const pct = `${Math.round(frac * 100)}%`;
  const aria = { role: "meter", "aria-valuemin": 0, "aria-valuemax": max, "aria-valuenow": n.value, "aria-label": n.label, "aria-valuetext": n.display ?? pct } as const;
  if (n.shape === "ring") {
    return (
      <div className="lc-meter lc-meter-ring" data-tone={n.tone ?? "neutral"} data-testid="live-meter">
        <span className="lc-meter-dial" {...aria}><Ring value={frac} className="size-14" strokeWidth={2.6} /><b>{pct}</b></span>
        <span className="min-w-0"><span className="lc-item-title">{n.label}</span>{n.display && n.display !== pct && <span className="lc-item-detail">{n.display}</span>}</span>
      </div>
    );
  }
  return (
    <div className="lc-meter" data-tone={n.tone ?? "neutral"} data-testid="live-meter">
      <div className="lc-meter-head"><span className="lc-item-title">{n.label}</span><span className="lc-meter-display">{n.display ?? pct}</span></div>
      <div className="lc-bar" {...aria}><span style={{ transform: `scaleX(${frac})` }} /></div>
    </div>
  );
}

export function PriceBreakdown({ n }: { n: N<"price_breakdown"> }) {
  const t = useT("app.chat.live");
  return (
    <div className="lc-price" data-testid="live-price">
      <dl>
        {n.items.map((it, i) => (
          <div key={i} className="lc-price-row">
            <dt><span className="lc-price-label">{it.label}</span>{it.detail && <span className="lc-item-detail">{it.detail}</span>}</dt>
            <dd>{it.amount}</dd>
          </div>
        ))}
        <div className="lc-price-row lc-price-total"><dt>{n.total.label || t("total")}</dt><dd key={n.total.amount} className="vx-fade">{n.total.amount}</dd></div>
      </dl>
      {n.note && <p className="lc-item-detail">{n.note}</p>}
    </div>
  );
}

// ── Layout ────────────────────────────────────────────────────────────────────
export function Tabs({ n }: { n: N<"tabs"> }) {
  const c = useCard();
  const id = useId();
  const [tab, setTab] = useState(n.value ?? n.tabs[0]!.id);
  // A patch can move the card to another tab ("show the Results tab").
  useEffect(() => { if (n.value) setTab(n.value); }, [n.value]);
  const cur = n.tabs.find((x) => x.id === tab) ?? n.tabs[0]!;
  const panel = useRef<HTMLDivElement>(null);
  useHeightTween(panel, cur.id);
  return (
    <div className="lc-tabs" data-testid="live-tabs">
      <Seg kind="tabs" options={n.tabs} value={cur.id} onPick={setTab} label={c.spec.title} testid="live-tab" idBase={id} />
      <div ref={panel} role="tabpanel" id={`${id}-p`} aria-labelledby={`${id}-${cur.id}`}>
        <div key={cur.id} className="lc-stack vx-fade"><Nodes nodes={cur.children} /></div>
      </div>
    </div>
  );
}

export function Accordion({ n }: { n: N<"accordion"> }) {
  const id = useId();
  const [open, setOpen] = useState<Set<number>>(() => new Set(n.items.flatMap((it, i) => (it.open ? [i] : []))));
  const flip = (i: number) => setOpen((s) => { const next = new Set(s); if (next.has(i)) next.delete(i); else next.add(i); return next; });
  return (
    <div className="lc-rows" data-testid="live-accordion">
      {n.items.map((it, i) => {
        const on = open.has(i);
        return (
          <div key={it.id ?? i}>
            <button type="button" className="lc-row lc-row-btn" aria-expanded={on} aria-controls={`${id}-${i}`} onClick={() => flip(i)}>
              <span className="min-w-0 flex-1"><span className="lc-item-title">{it.title}</span>{it.detail && <span className="lc-item-detail">{it.detail}</span>}</span>
              <UiGlyph name="chevron-down" className="lc-turn size-4 shrink-0" strokeWidth={2} />
            </button>
            <div className="vx-collapse" id={`${id}-${i}`} data-open={on} inert={!on || undefined}>
              <div><div className="lc-acc-body lc-stack"><Nodes nodes={it.children} /></div></div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function Columns({ n }: { n: N<"columns"> }) {
  return <div className="lc-columns" data-n={n.columns.length}>{n.columns.map((col, i) => <div key={i} className="lc-stack"><Nodes nodes={col.children} /></div>)}</div>;
}

export function TileGrid({ n }: { n: N<"grid"> }) {
  return (
    <ul className="lc-grid" data-testid="live-grid">
      {n.items.map((it, i) => (
        <li key={it.id ?? i} className="lc-gtile">
          {it.icon && <span className="tile tile-sm" aria-hidden><ToolGlyph name={it.icon} className="size-3.5" /></span>}
          <span className="lc-gtile-title">{it.title}</span>
          {it.value && <span key={it.value} className="lc-gtile-value vx-fade">{it.value}</span>}
          {it.detail && <span className="lc-item-detail">{it.detail}</span>}
        </li>
      ))}
    </ul>
  );
}

// ── Content ───────────────────────────────────────────────────────────────────
export function Callout({ n }: { n: N<"callout"> }) {
  return (
    <div className="lc-callout" data-tone={n.tone} role="note" data-testid="live-callout">
      <LcIcon name={n.tone} className="lc-callout-icon size-[18px]" />
      <div className="min-w-0 flex-1">
        {n.title && <p className="lc-item-title">{n.title}</p>}
        <Markdown text={n.md} className="lc-md" />
      </div>
    </div>
  );
}

export function Quote({ n }: { n: N<"quote"> }) {
  return (
    <figure className="lc-quote">
      <blockquote>{n.text}</blockquote>
      {(n.by || n.source) && <figcaption>{[n.by, n.source].filter(Boolean).join(", ")}</figcaption>}
    </figure>
  );
}

const CODE_LINES = 12;
export function CodeBlock({ n }: { n: N<"code"> }) {
  const t = useT("app.chat.live");
  const [copied, setCopied] = useState(false);
  const [open, setOpen] = useState(false);
  const lines = useMemo(() => n.code.replace(/\n+$/, "").split("\n"), [n.code]);
  const copy = () => { void copyText(n.code).then((ok) => { if (!ok) return; setCopied(true); setTimeout(() => setCopied(false), 1600); }); };
  const long = lines.length > CODE_LINES;
  const head = (
    <div className="lc-code-head">
      <span className="min-w-0 truncate">{n.title ?? n.language ?? t("code")}</span>
      <button type="button" className="icon-btn icon-btn-sm" onClick={copy} aria-label={copied ? t("copied") : t("copy")} title={copied ? t("copied") : t("copy")} data-testid="live-copy">
        {copied ? <DrawnCheck className="size-4" /> : <UiGlyph name="copy" />}
      </button>
    </div>
  );
  return (
    <div className="lc-codeblock" data-testid="live-code" data-language={n.language}>
      {head}
      <pre tabIndex={0}><code>{(long ? lines.slice(0, CODE_LINES) : lines).join("\n")}</code></pre>
      {long && <button type="button" className="btn btn-ghost btn-sm lc-more" aria-haspopup="dialog" onClick={() => setOpen(true)}>{t("showAllLines", { count: lines.length })}</button>}
      <Modal open={open} onClose={() => setOpen(false)} title={n.title ?? n.language ?? t("code")} size="xl"
        footer={<button type="button" className="btn btn-primary" onClick={copy}>{copied ? t("copied") : t("copy")}</button>}>
        <div className="lc-codeblock lc-codeblock-full"><pre tabIndex={0}><code>{n.code}</code></pre></div>
      </Modal>
    </div>
  );
}

const hostOf = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; } };

export function LinkRow({ n }: { n: N<"link"> }) {
  return (
    <a className="lc-link" href={n.url} target="_blank" rel="noopener noreferrer" data-testid="live-link">
      {n.image ? <Img src={n.image} alt="" className="lc-link-thumb" /> : <span className="tile tile-lg" aria-hidden><ToolGlyph name="globe" className="size-[22px]" /></span>}
      <span className="min-w-0 flex-1">
        <span className="lc-item-title truncate">{n.title}</span>
        <span className="lc-item-detail truncate">{[hostOf(n.url), n.description].filter(Boolean).join(" · ")}</span>
      </span>
      <UiGlyph name="external" className="size-4 shrink-0 lc-faint" />
    </a>
  );
}

const fileOf = (src: string) => (src.startsWith("vixi-file:") ? src.slice("vixi-file:".length) : "");

export function Gallery({ n }: { n: N<"gallery"> }) {
  const t = useT("app.chat.live");
  const [at, setAt] = useState<number | null>(null);
  const strip = useRef<HTMLUListElement>(null);
  const carousel = n.layout === "carousel";
  const images = useMemo(() => n.items.map((it) => ({ src: fileOf(it.src) ? "" : it.src, id: fileOf(it.src) || undefined, name: it.caption ?? it.alt })), [n.items]);
  const move = (d: number) => { const el = strip.current; if (el) el.scrollBy({ left: d * el.clientWidth * 0.8, behavior: "smooth" }); };
  return (
    <div className="lc-gallery-wrap" data-testid="live-gallery">
      <ul ref={strip} className="lc-gallery" data-layout={carousel ? "carousel" : "grid"} data-n={Math.min(n.items.length, 3)}>
        {n.items.map((it, i) => (
          <li key={i}>
            <button type="button" className="lc-shot" onClick={() => setAt(i)} aria-label={t("openImage", { name: it.caption ?? it.alt })} aria-haspopup="dialog" data-testid="live-gallery-item">
              <Img src={it.src} alt={it.alt} className="lc-shot-img" />
            </button>
            {it.caption && <span className="lc-caption">{it.caption}</span>}
          </li>
        ))}
      </ul>
      {carousel && n.items.length > 2 && (
        <div className="lc-gallery-nav">
          <button type="button" className="icon-btn icon-btn-sm" aria-label={t("previous")} onClick={() => move(-1)}><UiGlyph name="chevron" className="rotate-180" strokeWidth={2} /></button>
          <button type="button" className="icon-btn icon-btn-sm" aria-label={t("next")} onClick={() => move(1)}><UiGlyph name="chevron" strokeWidth={2} /></button>
        </div>
      )}
      {at !== null && <ImageViewer images={images} index={at} onClose={() => setAt(null)} />}
    </div>
  );
}

const clock = (s: number) => (Number.isFinite(s) ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}` : "0:00");

export function Media({ n }: { n: N<"media"> }) {
  return <Src src={n.src}>{(url) => (n.kind === "video" ? <Src src={n.poster}>{(poster) => <Video n={n} url={url} poster={poster} />}</Src> : <Audio n={n} url={url} />)}</Src>;
}

function Video({ n, url, poster }: { n: N<"media">; url: string | null; poster: string | null }) {
  return (
    <figure className="lc-media" data-testid="live-media" data-kind="video">
      {url
        ? <video className="lc-video" src={url} poster={poster ?? undefined} controls playsInline preload="none" aria-label={n.title} />
        : <div className="lc-video lc-img-empty" role="img" aria-label={n.title}><LcIcon name="play" className="size-5" /></div>}
      {n.title && <figcaption className="lc-caption">{n.title}</figcaption>}
    </figure>
  );
}

/** A small player in the system's look: an ink play button, the title, a thin scrubber and the time. */
function Audio({ n, url }: { n: N<"media">; url: string | null }) {
  const t = useT("app.chat.live");
  const audio = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [pos, setPos] = useState(0);
  const [len, setLen] = useState(0);
  const toggle = () => { const a = audio.current; if (!a) return; if (a.paused) void a.play().catch(() => {}); else a.pause(); };
  return (
    <div className="lc-audio" data-testid="live-media" data-kind="audio">
      <button type="button" className="icon-btn icon-btn-lg lc-audio-play" onClick={toggle} disabled={!url} aria-label={playing ? t("pause") : t("play")} aria-pressed={playing}>
        <LcIcon name={playing ? "pause" : "play"} strokeWidth={2.2} />
      </button>
      <span className="min-w-0 flex-1">
        <span className="lc-audio-head"><span className="lc-item-title truncate">{n.title ?? t("audio")}</span><span className="lc-audio-time">{clock(pos)}{len ? ` / ${clock(len)}` : ""}</span></span>
        <input type="range" className="lc-range lc-range-thin" min={0} max={len || 1} step="any" value={Math.min(pos, len || 1)} disabled={!len} aria-label={t("seek")}
          style={{ "--p": `${len ? (pos / len) * 100 : 0}%` } as CSSProperties}
          onChange={(e) => { const a = audio.current; if (a) { a.currentTime = Number(e.target.value); setPos(a.currentTime); } }} />
      </span>
      {url && (
        <audio ref={audio} src={url} preload="none" onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => { setPlaying(false); setPos(0); }}
          onTimeUpdate={(e) => setPos(e.currentTarget.currentTime)} onLoadedMetadata={(e) => setLen(e.currentTarget.duration)} onDurationChange={(e) => setLen(e.currentTarget.duration)} />
      )}
    </div>
  );
}

const initials = (name: string) => name.trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? "").join("");

export function AvatarList({ n }: { n: N<"avatar_list"> }) {
  const t = useT("app.chat.live");
  return (
    <ul className="lc-people" data-testid="live-people">
      {n.items.map((it, i) => (
        <li key={i} className="lc-person">
          <span className="lc-avatar" aria-hidden>{it.image ? <Img src={it.image} alt="" className="lc-avatar-img" /> : initials(it.name)}</span>
          <span className="min-w-0 flex-1"><span className="lc-item-title truncate">{it.name}</span>{it.detail && <span className="lc-item-detail truncate">{it.detail}</span>}</span>
          {it.status && <span className="lc-presence" data-status={it.status}><i className="dot" aria-hidden />{t(`presence.${it.status}`)}</span>}
        </li>
      ))}
    </ul>
  );
}

export function StepsGuide({ n }: { n: N<"steps_guide"> }) {
  return (
    <ol className="lc-guide" data-testid="live-guide">
      {n.steps.map((it, i) => (
        <li key={i}>
          <span className="lc-guide-n" aria-hidden>{i + 1}</span>
          <div className="min-w-0 flex-1">
            <p className="lc-item-title">{it.title}</p>
            {it.detail && <p className="lc-guide-detail">{it.detail}</p>}
            {it.image && <Img src={it.image} alt="" className="lc-guide-img" />}
          </div>
        </li>
      ))}
    </ol>
  );
}

// ── Inputs ────────────────────────────────────────────────────────────────────
export function Checklist({ n }: { n: N<"checklist"> }) {
  const t = useT("app.chat.live");
  const c = useCard();
  const id = useId();
  const v = c.values[n.id];
  const on = new Set(Array.isArray(v) ? v.map(String) : []);
  const flip = (o: string) => { const next = new Set(on); if (next.has(o)) next.delete(o); else next.add(o); c.setValue(n.id, n.items.map((x) => x.id).filter((x) => next.has(x))); };
  return (
    <div data-testid="live-checklist">
      <div className="lc-field-head">
        <p id={id} className="label">{n.label ?? t("checklist")}</p>
        <span className="lc-field-value" aria-live="polite">{t("checked", { done: on.size, total: n.items.length })}</span>
      </div>
      <div className="lc-rows" role="group" aria-labelledby={id}>
        {n.items.map((it) => (
          <button key={it.id} type="button" role="checkbox" aria-checked={on.has(it.id)} disabled={!c.editable} className="lc-row lc-row-btn lc-check-row" data-testid="live-check" onClick={() => flip(it.id)}>
            <Tick on={on.has(it.id)} />
            <span className="min-w-0 flex-1"><span className="lc-item-title">{it.label}</span>{it.detail && <span className="lc-item-detail">{it.detail}</span>}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

export function CalendarSlots({ n }: { n: N<"calendar_slots"> }) {
  const t = useT("app.chat.live");
  const c = useCard();
  const id = useId();
  const value = c.values[n.id];
  const err = c.errors[n.id];
  const days = useMemo(() => {
    const m = new Map<string, typeof n.slots>();
    for (const s of n.slots) m.set(s.day, [...(m.get(s.day) ?? []), s]);
    return [...m];
  }, [n.slots]);
  const sends = !!n.action;
  const off = !c.editable || (sends && !c.canAct);
  const pick = (sid: string) => { c.setValue(n.id, sid); if (sends) c.act(n.action!, { [n.id]: sid }); };
  const chosen = n.slots.find((s) => s.id === value);
  return (
    <div className="lc-slots" role="radiogroup" aria-labelledby={id} data-testid="live-slots" data-invalid={!!err || undefined}>
      <p id={id} className="label">{n.label ?? t("pickTime")}</p>
      {days.map(([day, slots]) => (
        <div key={day} className="lc-slot-day">
          <p className="lc-slot-name">{day}</p>
          <div className="lc-chips">
            {slots.map((s) => (
              <button key={s.id} type="button" role="radio" className="chip chip-filter" data-testid="live-slot" data-slot={s.id} aria-checked={value === s.id} disabled={off} title={s.detail}
                onClick={() => pick(s.id)}>{s.time}{s.detail && <i className="dot lc-slot-flag" aria-hidden />}</button>
            ))}
          </div>
        </div>
      ))}
      {err ? <p className="field-help lc-field-error" role="alert" data-testid="live-field-error">{t("pickTime")}</p>
        : chosen?.detail ? <p key={chosen.id} className="field-help vx-fade">{chosen.day} {chosen.time}: {chosen.detail}</p> : null}
    </div>
  );
}
