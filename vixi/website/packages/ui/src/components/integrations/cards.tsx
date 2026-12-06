"use client";
// Chat cards for the weather and maps tools (docs/INTEGRATIONS.md §3): a weather card, a schematic map card (route line or
// numbered places, drawn locally: no map tiles, so nothing about the user's places leaves the app to draw it) and the
// "Use my location" consent card. Thread cards (.vc in chat.css), tokens only (integrations.css).
import { memo, useMemo, useState } from "react";
import { useLocale, useT } from "../i18n/provider";
import { Spinner, cx } from "../ui";
import { useLiveActions } from "../app/chat/live/context";
import { MapGlyph, WxGlyph } from "./glyphs";
import {
  coarse, hourOf, money, pathD, projector, weekdayOf, type Listing, type ListingSource, type Listings, type LocationPurpose, type MapCard as MapData, type MapPlace,
  type SourceStatus, type StepParts, type TransitLeg, type Weather,
} from "./parse";
import "../app/chat/chat.css"; // the thread-card kit (.vc) these cards are built from
import "./integrations.css";

type T = ReturnType<typeof useT>;
const deg = (v: number | undefined) => (v === undefined ? "–" : `${Math.round(v)}°`);

// ------------------------------------------------------------------------------------------------------------ weather
export const WeatherCard = memo(function WeatherCard({ w }: { w: Weather }) {
  const t = useT("app.chat.integrations");
  const locale = useLocale();
  const c = w.current;
  const today = w.daily[0];
  const focus = w.focusDate ? w.daily.find((d) => d.date === w.focusDate) : undefined;
  const hours = w.hourly.slice(0, 12);
  const days = w.daily.slice(0, 7);
  const lo = Math.min(...days.map((d) => d.lo ?? Infinity));
  const hi = Math.max(...days.map((d) => d.hi ?? -Infinity));
  const span = Math.max(1, hi - lo);
  const cond = (i: Weather["current"]["icon"]) => t(`cond.${i}`);
  const facts = [
    c.feels !== undefined && t("feelsLike", { temp: deg(c.feels) }),
    c.wind !== undefined && t("wind", { speed: c.wind, unit: w.units.wind, dir: c.wind_dir ?? "" }).trim(),
    c.humidity !== undefined && t("humidity", { pct: c.humidity }),
  ].filter(Boolean) as string[];
  return (
    <section className="card vc vx-rise ig-card" data-testid="weather-card" aria-label={t("weatherIn", { place: w.location.name })}>
      <div className="vc-head">
        <span className="tile ig-wx-tile" data-wx={c.icon} aria-hidden><WxGlyph icon={c.icon} day={c.is_day !== false} /></span>
        <div className="vc-head-text">
          <h3 className="vc-title">{w.location.name}</h3>
          <p className="vc-sub">{cond(c.icon)}{today && <> · {t("hiLo", { hi: deg(today.hi), lo: deg(today.lo) })}</>}</p>
        </div>
        <span className="ig-temp tabular-nums" aria-label={t("nowTemp", { temp: deg(c.temp) })}>{deg(c.temp)}</span>
      </div>
      <div className="vc-body">
        {facts.length > 0 && <p className="ig-facts">{facts.join(" · ")}</p>}
        {focus && (
          <div className="ig-focus" data-testid="weather-focus">
            <WxGlyph icon={focus.icon} className="size-5" />
            <span><strong>{weekdayOf(focus.date, locale, "long")}</strong> · {cond(focus.icon)} · {t("hiLo", { hi: deg(focus.hi), lo: deg(focus.lo) })}
              {focus.precip ? ` · ${t("precip", { amount: focus.precip, unit: w.units.precip })}` : ""}</span>
          </div>
        )}
        {hours.length > 0 && (
          <ol className="ig-hours" aria-label={t("nextHours")}>
            {hours.map((h, i) => (
              <li key={h.time} className="ig-hour">
                <span className="ig-hour-t">{i === 0 ? t("now") : hourOf(h.time, locale)}</span>
                <WxGlyph icon={h.icon} day={h.is_day !== false} className="size-5" aria-label={cond(h.icon)} />
                <span className="ig-hour-v tabular-nums">{deg(h.temp)}</span>
              </li>
            ))}
          </ol>
        )}
        {days.length > 1 && (
          <ul className="vc-rows" aria-label={t("nextDays")}>
            {days.map((d, i) => (
              <li key={d.date} className="vc-row ig-day" data-on={d.date === w.focusDate || undefined}>
                <span className="ig-day-name">{i === 0 ? t("today") : weekdayOf(d.date, locale)}</span>
                <WxGlyph icon={d.icon} className="size-5 ig-day-icon" aria-label={cond(d.icon)} />
                <span className="ig-day-rain tabular-nums">{d.precip ? t("precip", { amount: d.precip, unit: w.units.precip }) : ""}</span>
                <span className="ig-day-lo tabular-nums">{deg(d.lo)}</span>
                <span className="ig-range" aria-hidden>
                  <span style={{ insetInlineStart: `${(((d.lo ?? lo) - lo) / span) * 100}%`, width: `${Math.max(6, (((d.hi ?? hi) - (d.lo ?? lo)) / span) * 100)}%` }} />
                </span>
                <span className="ig-day-hi tabular-nums">{deg(d.hi)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="vc-foot">
        <span className="vc-foot-note">
          {w.location.approximate && <>{t("approx")} · </>}
          {w.source?.name ? t("source", { name: w.source.name, license: w.source.license ?? "" }).replace(/\s*\(\)$/, "") : null}
        </span>
        {w.askLocation && <UseLocation purpose="weather" compact />}
      </div>
    </section>
  );
});

// --------------------------------------------------------------------------------------------------------------- map
const W = 640, H = 260;

export const MapCard = memo(function MapCard({ m }: { m: MapData }) {
  const t = useT("app.chat.integrations");
  const tw = useT("app.chat.world");
  const [open, setOpen] = useState(false);
  const pts = useMemo<Array<[number, number]>>(() => [...m.line, ...m.markers.map((x) => [x.lat, x.lon] as [number, number])], [m]);
  const proj = useMemo(() => projector(pts, W, H), [pts]);
  const d = m.line.length > 1 ? pathD(m.line, proj) : "";
  const from = m.markers.find((x) => x.role === "origin");
  const to = m.markers.find((x) => x.role === "destination");
  const s = m.summary ?? {};
  const mode = m.mode && ["driving", "walking", "cycling", "transit"].includes(m.mode) ? t(`mode.${m.mode}`) : null;
  const dur = s.duration_min === undefined ? s.duration
    : s.duration_min >= 60 ? t("durHm", { h: Math.floor(s.duration_min / 60), m: String(s.duration_min % 60).padStart(2, "0") }) : t("durM", { m: s.duration_min });
  const transit = m.legs.length > 0;
  const title = m.view === "route"
    ? transit && dur && s.depart && s.arrive ? tw("transitTitle", { duration: dur, depart: s.depart, arrive: s.arrive })
    : dur && s.distance_km !== undefined ? t("routeTitle", { duration: dur, km: s.distance_km })
      : s.straight_line_km !== undefined ? t("straightLine", { km: s.straight_line_km }) : t("route")
    : t("placesTitle", { count: m.places.length || m.markers.filter((x) => x.role === "place").length });
  const sub = m.view === "route" ? [mode, transit && s.transfers !== undefined ? tw("transfers", { count: s.transfers }) : null,
    from && to ? `${short(from.label)} → ${short(to.label)}` : null].filter(Boolean).join(" · ")
    : from && !LATLON.test(from.label) ? t("near", { place: short(from.label) }) : m.title ?? "";
  return (
    <section className="card vc vx-rise ig-card" data-testid="map-card" aria-label={title}>
      <div className="vc-head">
        <span className="tile" aria-hidden><MapGlyph name={m.view === "route" ? "route" : "pin"} /></span>
        <div className="vc-head-text">
          <h3 className="vc-title tabular-nums">{title}</h3>
          {sub && <p className="vc-sub">{sub}</p>}
        </div>
      </div>
      <div className="vc-body">
        <svg className="ig-map" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={t("mapOf", { what: [title, sub].filter(Boolean).join(", ") })} preserveAspectRatio="xMidYMid meet">
          <defs>
            <pattern id="ig-grid" width="32" height="32" patternUnits="userSpaceOnUse"><path d="M32 0H0V32" className="ig-grid" /></pattern>
          </defs>
          <rect width={W} height={H} className="ig-map-bg" />
          <rect width={W} height={H} fill="url(#ig-grid)" />
          {d && <><path d={d} className="ig-casing" /><path d={d} className="ig-line" pathLength={1} /></>}
          {!d && from && to && (() => { const [x1, y1] = proj(from.lat, from.lon); const [x2, y2] = proj(to.lat, to.lon); return <path d={`M${x1} ${y1}L${x2} ${y2}`} className="ig-straight" />; })()}
          {m.markers.map((x, i) => {
            const [cx2, cy2] = proj(x.lat, x.lon);
            if (x.role === "origin") return <circle key={i} cx={cx2} cy={cy2} r={9} className="ig-origin" />;
            if (x.role === "destination") return <g key={i} className="ig-dest" transform={`translate(${cx2} ${cy2})`}><circle r={13} /><circle r={4.5} className="ig-dest-dot" /></g>;
            return <g key={i} className="ig-place" transform={`translate(${cx2} ${cy2})`}><circle r={14} /><text dy="0.35em">{x.n ?? i + 1}</text></g>;
          })}
        </svg>
        {transit && <Legs legs={m.legs} />}
        {m.places.length > 0 && (
          <ol className="vc-rows">
            {m.places.map((p) => <PlaceRow key={p.n} p={p} />)}
          </ol>
        )}
        {m.steps.length > 0 && (
          <div className="ig-steps">
            <button type="button" className="ig-steps-toggle" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
              <span>{t("steps", { count: m.steps.length })}</span>
              <svg viewBox="0 0 24 24" className="size-4 ig-chev" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M6 9l6 6 6-6" /></svg>
            </button>
            <div className="ig-steps-body" data-open={open || undefined}>
              <ol className="vc-rows" inert={!open || undefined}>
                {m.steps.map((st, i) => (
                  <li key={i} className="vc-row"><span className="ig-n tabular-nums" aria-hidden>{i + 1}</span><span className="vc-row-text ig-wrap">{stepText(t, st)}</span>
                    {st.distance_m > 0 && <span className="vc-row-meta">{st.distance_m >= 1000 ? t("km", { km: Math.round(st.distance_m / 100) / 10 }) : t("m", { m: st.distance_m })}</span>}</li>
                ))}
              </ol>
            </div>
          </div>
        )}
      </div>
      <div className="vc-foot">
        <span className="vc-foot-note">
          {transit ? tw("schedules", { source: m.source ?? "Transitous" }) : <>{m.view === "route" && s.duration ? `${t("noTraffic")} · ` : ""}{t("osm")}</>}
        </span>
        {m.link && m.appleLink ? (
          <span className="vc-btns ig-links">
            <a className="btn btn-secondary" href={m.link} target="_blank" rel="noopener noreferrer"><MapGlyph name="external" className="size-4" />{tw("googleMaps")}</a>
            <a className="btn btn-secondary" href={m.appleLink} target="_blank" rel="noopener noreferrer"><MapGlyph name="external" className="size-4" />{tw("appleMaps")}</a>
          </span>
        ) : m.link && <a className="btn btn-secondary" href={m.link} target="_blank" rel="noopener noreferrer"><MapGlyph name="external" className="size-4" />{t("openInMaps")}</a>}
      </div>
    </section>
  );
});

function PlaceRow({ p }: { p: MapPlace }) {
  const t = useT("app.chat.integrations");
  const tw = useT("app.chat.world");
  const hasHours = p.open_now !== undefined || !!p.hours_today;
  return (
    <li className="vc-row ig-place-row">
      <span className="ig-n tabular-nums" aria-hidden>{p.n}</span>
      <span className="ig-listing-main">
        {p.link ? <a className="ig-link ig-listing-title" href={p.link} target="_blank" rel="noopener noreferrer">{p.name}</a> : <span className="ig-listing-title">{p.name}</span>}
        {hasHours && (
          <span className="ig-listing-meta ig-hours-line">
            {p.open_now !== undefined && <span className={cx("badge ig-open", p.open_now && "badge-success")}>{tw(p.open_now ? "open" : "closed")}</span>}
            {p.hours_today && <span className="tabular-nums">{p.hours_today}</span>}
          </span>
        )}
      </span>
      {p.distance_km !== undefined && <span className="vc-row-meta">{t("km", { km: p.distance_km })}</span>}
    </li>
  );
}

/** Transit legs as a short timeline: walks muted, rides with their line's own colour (the agency's GTFS colour). */
function Legs({ legs }: { legs: TransitLeg[] }) {
  const tw = useT("app.chat.world");
  return (
    <ol className="ig-legs" aria-label={tw("legs")}>
      {legs.map((l, i) => l.mode === "walk" ? (
        <li key={i} className="ig-leg ig-leg-walk">
          <span className="ig-leg-icon" aria-hidden><MapGlyph name="walk" className="size-4" /></span>
          <span className="ig-leg-main">{tw("walkMin", { m: l.duration_min })}{l.to ? ` · ${l.to}` : ""}</span>
          {l.depart && <span className="ig-leg-time tabular-nums">{l.depart}</span>}
        </li>
      ) : (
        <li key={i} className="ig-leg">
          <span className="ig-route tabular-nums" style={l.color ? { background: l.color, color: l.text_color ?? "#fff" } : undefined}>
            {l.route ?? tw(`legMode.${l.mode}`)}
          </span>
          <span className="ig-leg-main">
            <span className="ig-leg-title">{tw(`legMode.${l.mode}`)}{l.headsign ? ` · ${tw("toward", { place: l.headsign })}` : ""}</span>
            <span className="ig-leg-sub">{[l.from && l.to ? `${l.from} → ${l.to}` : null, l.stops ? tw("stops", { count: l.stops }) : null, tw("minutes", { m: l.duration_min })].filter(Boolean).join(" · ")}</span>
          </span>
          {l.depart && <span className="ig-leg-time tabular-nums">{l.depart}</span>}
        </li>
      ))}
    </ol>
  );
}

// ---------------------------------------------------------------------------------------------------------- listings
const SOURCE_NAME: Record<ListingSource, string> = { facebook: "Facebook Marketplace", kijiji: "Kijiji", craigslist: "Craigslist", ebay: "eBay" };
const STATUS_TONE: Record<SourceStatus, string | undefined> = {
  ok: "badge-success", no_browser: "badge-warn", browser_offline: "badge-warn", login_required: "badge-warn", blocked: undefined, error: undefined, skipped: undefined,
};

/** Used listings from marketplace_search: ranked rows with price, place, condition and flags; no remote images (CSP, privacy). */
export const ListingsCard = memo(function ListingsCard({ l }: { l: Listings }) {
  const tw = useT("app.chat.world");
  const locale = useLocale();
  const cur = l.market.currency;
  const title = [tw("listingsTitle", { count: l.listings.length }), l.market.median !== undefined ? tw("median", { price: money(l.market.median, cur, locale) }) : null]
    .filter(Boolean).join(" · ");
  const sub = l.near ? tw("queryNear", { query: l.query, place: short(l.near) }) : l.query;
  const newLine = l.market.new_price !== undefined
    ? l.market.new_source ? tw("newAt", { store: l.market.new_source, price: money(l.market.new_price, cur, locale) }) : tw("newPrice", { price: money(l.market.new_price, cur, locale) })
    : null;
  return (
    <section className="card vc vx-rise ig-card" data-testid="listings-card" aria-label={[title, sub].join(", ")}>
      <div className="vc-head">
        <span className="tile" aria-hidden><MapGlyph name="tag" /></span>
        <div className="vc-head-text">
          <h3 className="vc-title tabular-nums">{title}</h3>
          <p className="vc-sub">{sub}</p>
        </div>
      </div>
      <div className="vc-body">
        {newLine && <p className="ig-facts">{l.market.new_url ? <a className="ig-link" href={l.market.new_url} target="_blank" rel="noopener noreferrer">{newLine}</a> : newLine}</p>}
        {l.listings.length > 0 ? (
          <ol className="vc-rows">
            {l.listings.map((x) => <ListingRow key={`${x.source}:${x.rank}`} x={x} fallbackCur={cur} />)}
          </ol>
        ) : <p className="vc-sub">{tw("noListings")}</p>}
      </div>
      {l.sources.length > 0 && (
        <div className="vc-foot ig-sources" aria-label={tw("sourcesLabel")}>
          {l.sources.map((s) => (
            <span key={s.id} className={cx("badge", STATUS_TONE[s.status])} data-status={s.status}>
              {SOURCE_NAME[s.id]} · {s.status === "ok" ? (s.read ?? 0) : tw(`status.${s.status}`)}
            </span>
          ))}
        </div>
      )}
    </section>
  );
});

function ListingRow({ x, fallbackCur }: { x: Listing; fallbackCur?: string }) {
  const t = useT("app.chat.integrations");
  const tw = useT("app.chat.world");
  const locale = useLocale();
  const cur = x.currency ?? fallbackCur;
  const km = x.distance_km === undefined ? null : x.distance_approx ? tw("kmApprox", { km: x.distance_km }) : t("km", { km: x.distance_km });
  const meta = [SOURCE_NAME[x.source], x.location && !km ? x.location : null, km, x.condition ? tw(`cond.${x.condition}`) : null,
    x.vs_new_pct !== undefined && x.vs_new_pct > 0 ? tw("underNew", { pct: x.vs_new_pct }) : null].filter(Boolean).join(" · ");
  return (
    <li className="vc-row ig-listing">
      <span className="ig-n tabular-nums" aria-hidden>{x.rank}</span>
      <span className="ig-listing-main">
        {x.url ? <a className="ig-link ig-listing-title" href={x.url} target="_blank" rel="noopener noreferrer">{x.title}</a> : <span className="ig-listing-title">{x.title}</span>}
        <span className="ig-listing-meta">{meta}</span>
        {x.flags.length > 0 && (
          <span className="ig-listing-flag" title={x.flags.join("\n")}>
            <MapGlyph name="warn" className="size-3.5" />
            <span>{x.flags[0]}{x.flags.length > 1 ? ` ${tw("moreFlags", { count: x.flags.length - 1 })}` : ""}</span>
          </span>
        )}
      </span>
      <span className="ig-price tabular-nums">
        {money(x.price, cur, locale)}
        {x.shipping ? <span className="ig-ship">{tw("shipping", { price: money(x.shipping, cur, locale) })}</span> : null}
      </span>
    </li>
  );
}

/** A route step in the user's language (structured parts from maps.py), else the router's English text. */
function stepText(t: T, st: { text: string; m?: StepParts }): string {
  const m = st.m;
  if (!m) return st.text;
  return t(`step.${m.k}`, { road: m.road ?? "", exit: m.exit ?? "", dir: m.dir ? t(`dir.${m.dir}`) : "", turn: m.turn ? t(`turnDir.${m.turn}`) : "" });
}

const short = (s: string) => s.split(",")[0]!.trim();
/** A shared device position is a label like "45.523,-73.581": not a place name to show. */
const LATLON = /^\s*-?\d+(\.\d+)?\s*,\s*-?\d+(\.\d+)?\s*$/;

// ---------------------------------------------------------------------------------------------------- location consent
type GeoState = "idle" | "locating" | "denied" | "unavailable" | "sent" | "busy";

/** True when this document may not use geolocation (Permissions-Policy); unknown = false (try, and handle the error). */
function geoBlocked(): boolean {
  if (typeof document === "undefined" || typeof navigator === "undefined") return false;
  if (!navigator.geolocation) return true;
  const fp = (document as Document & { featurePolicy?: { allowsFeature?: (f: string) => boolean } }).featurePolicy;
  try { return typeof fp?.allowsFeature === "function" ? !fp.allowsFeature("geolocation") : false; } catch { return false; }
}

/** "Use my location": the device asks the user first; the position goes into the chat rounded to ~100 m, once. */
export function UseLocation({ purpose, compact = false }: { purpose: LocationPurpose; compact?: boolean }) {
  const t = useT("app.chat.integrations");
  const actions = useLiveActions();
  const [st, setSt] = useState<GeoState>("idle");
  const go = () => {
    const geo = typeof navigator !== "undefined" ? navigator.geolocation : undefined;
    if (!geo || !actions) { setSt("unavailable"); return; }
    setSt("locating");
    geo.getCurrentPosition(
      (p) => {
        const ok = actions.send(t(purpose === "maps" ? "messageMaps" : "messageWeather", { lat: coarse(p.coords.latitude), lon: coarse(p.coords.longitude) }));
        setSt(ok ? "sent" : "busy");
      },
      (e) => setSt(e.code === 1 ? "denied" : "unavailable"),
      { enableHighAccuracy: false, maximumAge: 600_000, timeout: 15_000 },
    );
  };
  if (st === "sent") return <span className="vc-result ig-fade" data-tone="ok" role="status"><MapGlyph name="check" className="size-4" />{t("shared")}</span>;
  // A host that may not ask at all (a page policy or a webview without the location permission): say so instead of a
  // button that can only fail.
  if (st === "idle" && geoBlocked()) return <span className="vc-foot-note" role="status">{t("unavailable")}</span>;
  const note = st === "denied" ? t("denied") : st === "unavailable" ? t("unavailable") : st === "busy" ? t("busy") : null;
  return (
    <div className={cx("ig-loc", compact && "ig-loc-compact")}>
      {note && <span className="vc-foot-note ig-fade" role="status">{note}</span>}
      <button type="button" className={cx("btn", compact ? "btn-secondary" : "btn-primary")} onClick={go} disabled={st === "locating" || actions?.busy}>
        {st === "locating" ? <Spinner className="size-4" /> : <MapGlyph name="locate" className="size-4" />}
        {st === "locating" ? t("locating") : t("useLocation")}
      </button>
    </div>
  );
}

export function LocationAskCard({ purpose }: { purpose: LocationPurpose }) {
  const t = useT("app.chat.integrations");
  return (
    <section className="card vc vx-rise ig-card" data-testid="location-ask-card" aria-label={t("askTitle")}>
      <div className="vc-head">
        <span className="tile" aria-hidden><MapGlyph name="locate" /></span>
        <div className="vc-head-text">
          <h3 className="vc-title">{t("askTitle")}</h3>
          <p className="vc-sub">{t(purpose === "maps" ? "askWhyMaps" : "askWhyWeather")}</p>
        </div>
      </div>
      <div className="vc-foot ig-ask-foot">
        <span className="vc-foot-note">{t("askPrivacy")}</span>
        <UseLocation purpose={purpose} />
      </div>
    </section>
  );
}

export type { T };
