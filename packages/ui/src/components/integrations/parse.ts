// Result shapes of the weather and maps tools (python hermes_plugin/weather.py, maps.py; docs/INTEGRATIONS.md §3).
// Pure: no React, tested in parse.test.ts.

export type WxIcon = "clear" | "partly" | "cloudy" | "fog" | "drizzle" | "rain" | "showers" | "sleet" | "snow" | "thunder";
export const WX_ICONS: readonly WxIcon[] = ["clear", "partly", "cloudy", "fog", "drizzle", "rain", "showers", "sleet", "snow", "thunder"];

/** A route step as a message key + values (maps.py step_parts), worded by the client in the user's language. */
export interface StepParts { k: string; road?: string; turn?: string; dir?: string; exit?: number }
export const STEP_KEYS = ["depart", "departOn", "arrive", "arriveLeft", "arriveRight", "turn", "turnOnto", "keep", "keepOnto", "roundaboutExit",
  "roundaboutExitOnto", "roundabout", "merge", "mergeOnto", "ramp", "rampOnto", "exitRamp", "exitRampOnto", "cont", "contOnto", "contTurn"] as const;
export const STEP_DIRS = ["n", "ne", "e", "se", "s", "sw", "w", "nw"] as const;
export const STEP_TURNS = ["left", "right", "slightLeft", "slightRight", "sharpLeft", "sharpRight", "straight", "uturn"] as const;
const stepParts = (v: unknown): StepParts | undefined => {
  if (!v || typeof v !== "object") return undefined;
  const o = v as Record<string, unknown>;
  if (!STEP_KEYS.includes(o.k as (typeof STEP_KEYS)[number])) return undefined;
  if (o.dir !== undefined && !STEP_DIRS.includes(o.dir as (typeof STEP_DIRS)[number])) return undefined;
  if (o.turn !== undefined && !STEP_TURNS.includes(o.turn as (typeof STEP_TURNS)[number])) return undefined;
  if (/Onto$|On$/.test(o.k as string) && typeof o.road !== "string") return undefined;
  if (String(o.k).startsWith("roundaboutExit") && typeof o.exit !== "number") return undefined;
  if (/^(turn|keep|contTurn)/.test(o.k as string) && typeof o.turn !== "string") return undefined;
  if (/^depart/.test(o.k as string) && typeof o.dir !== "string") return undefined;
  return { k: o.k as string, road: typeof o.road === "string" ? o.road : undefined, turn: o.turn as string | undefined, dir: o.dir as string | undefined, exit: typeof o.exit === "number" ? o.exit : undefined };
};

export interface WxNow { time?: string; temp?: number; feels?: number; humidity?: number; wind?: number; wind_dir?: string; gust?: number; precip?: number; uv?: number; icon: WxIcon; condition?: string; is_day?: boolean }
export interface WxHour { time: string; temp?: number; icon: WxIcon; precip?: number; precip_prob?: number; is_day?: boolean }
export interface WxDay { date: string; hi?: number; lo?: number; icon: WxIcon; condition?: string; precip?: number; precip_prob?: number; uv?: number }
export interface Weather {
  location: { name: string; lat: number; lon: number; source?: string; approximate?: boolean };
  units: { temp: string; wind: string; precip: string };
  current: WxNow; hourly: WxHour[]; daily: WxDay[];
  source?: { name?: string; license?: string; url?: string };
  focusDate?: string; askLocation: boolean;
}
export interface MapMarker { lat: number; lon: number; role: "origin" | "destination" | "place"; label: string; n?: number }
export interface MapCard {
  view: "route" | "places"; mode?: string; title?: string;
  markers: MapMarker[]; line: Array<[number, number]>; bbox?: [number, number, number, number];
  summary?: { distance_km?: number; duration_min?: number; duration?: string; straight_line_km?: number };
  steps: Array<{ text: string; distance_m: number; m?: StepParts }>; link?: string;
  places: Array<{ name: string; distance_km?: number; link?: string; address?: string; n: number }>;
}
export type LocationPurpose = "weather" | "maps";

type O = Record<string, unknown>;
const obj = (v: unknown): O | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as O) : null);
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const str = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);
const icon = (v: unknown): WxIcon => (WX_ICONS.includes(v as WxIcon) ? (v as WxIcon) : "cloudy");

export const INTEGRATION_TOOLS = new Set(["weather", "maps"]);

export function cardKind(r: unknown): "weather" | "map" | "location_ask" | null {
  const k = obj(obj(r)?.card)?.kind;
  return k === "weather" || k === "map" || k === "location_ask" ? k : null;
}

export function weatherOf(r: unknown): Weather | null {
  const o = obj(r);
  const loc = obj(o?.location);
  const cur = obj(o?.current);
  if (!o || o.ok === false || !loc || !cur) return null;
  const card = obj(o.card) ?? {};
  const u = obj(o.units) ?? {};
  const hours = Array.isArray(o.hourly) ? o.hourly : [];
  const days = Array.isArray(o.daily) ? o.daily : [];
  return {
    location: { name: str(loc.name) ?? `${num(loc.lat)?.toFixed(2)}, ${num(loc.lon)?.toFixed(2)}`, lat: num(loc.lat) ?? 0, lon: num(loc.lon) ?? 0, source: str(loc.source), approximate: loc.approximate === true },
    units: { temp: str(u.temp) ?? "°", wind: str(u.wind) ?? "", precip: str(u.precip) ?? "" },
    current: { ...(cur as unknown as WxNow), icon: icon(cur.icon), temp: num(cur.temp), feels: num(cur.feels) },
    hourly: hours.map(obj).filter((h): h is O => !!h && typeof h.time === "string").map((h) => ({ ...(h as unknown as WxHour), icon: icon(h.icon), temp: num(h.temp) })),
    daily: days.map(obj).filter((d): d is O => !!d && typeof d.date === "string").map((d) => ({ ...(d as unknown as WxDay), icon: icon(d.icon), hi: num(d.hi), lo: num(d.lo) })),
    source: obj(o.source) as Weather["source"] ?? undefined,
    focusDate: str(card.date), askLocation: card.ask_location === true,
  };
}

export function mapOf(r: unknown): MapCard | null {
  const o = obj(r);
  const c = obj(o?.card);
  if (!o || !c || c.kind !== "map") return null;
  const markers = (Array.isArray(c.markers) ? c.markers : []).map(obj).filter((m): m is O => !!m && num(m.lat) !== undefined && num(m.lon) !== undefined)
    .map((m) => ({ lat: m.lat as number, lon: m.lon as number, role: (m.role === "origin" || m.role === "destination" ? m.role : "place") as MapMarker["role"], label: str(m.label) ?? "", n: num(m.n) }));
  if (!markers.length) return null;
  const line = (Array.isArray(c.line) ? c.line : []).filter((p): p is [number, number] => Array.isArray(p) && num(p[0]) !== undefined && num(p[1]) !== undefined);
  if (line.length > 1) { // the ends sit on the drawn line (the router snaps addresses to the nearest road), as in a maps app
    const first = line[0]!, last = line[line.length - 1]!;
    for (const mk of markers) {
      if (mk.role === "origin") [mk.lat, mk.lon] = first;
      else if (mk.role === "destination") [mk.lat, mk.lon] = last;
    }
  }
  const rows = Array.isArray(o.places) ? o.places : Array.isArray(o.results) ? o.results : [];
  const places = rows.map(obj).filter((p): p is O => !!p).slice(0, 12)
    .map((p, i) => ({ name: str(p.name) ?? str(p.query) ?? str(p.to) ?? str(p.address)?.split(",")[0] ?? "", distance_km: num(p.distance_km) ?? num(p.straight_line_km), link: str(p.link), address: str(p.address), n: i + 1 }));
  const bbox = Array.isArray(c.bbox) && c.bbox.length === 4 && c.bbox.every((x) => num(x) !== undefined) ? (c.bbox as [number, number, number, number]) : undefined;
  const steps = (Array.isArray(c.steps) ? c.steps : []).map(obj).filter((s): s is O => !!s && typeof s.text === "string").map((s) => ({ text: s.text as string, distance_m: num(s.distance_m) ?? 0, m: stepParts(s.m) }));
  return {
    view: c.view === "route" ? "route" : "places", mode: str(c.mode), title: str(c.title), markers, line, bbox,
    summary: obj(c.summary) as MapCard["summary"] ?? undefined, steps, link: str(c.link) ?? str(o.link), places: c.view === "route" ? [] : places,
  };
}

export const locationPurposeOf = (r: unknown): LocationPurpose | null => {
  const c = obj(obj(r)?.card);
  return c?.kind === "location_ask" ? (c.purpose === "maps" ? "maps" : "weather") : null;
};

// ---------------------------------------------------------------- geometry (Web Mercator into a fixed viewBox)
const merc = (lat: number, lon: number): [number, number] => {
  const s = Math.sin((Math.max(-85, Math.min(85, lat)) * Math.PI) / 180);
  return [(lon + 180) / 360, 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)];
};

/** A projector for the points into a W×H box with padding, aspect kept; a single point gets a city-sized window. */
export function projector(points: Array<[number, number]>, w: number, h: number, pad = 0.14): (lat: number, lon: number) => [number, number] {
  const xy = points.map(([a, b]) => merc(a, b));
  const xs = xy.map((p) => p[0]), ys = xy.map((p) => p[1]);
  let [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const minSpan = 0.000016; // ~600 m at mid latitudes: a short walk fills the map; one place still looks like a street map
  if (x1 - x0 < minSpan) { const c = (x0 + x1) / 2; x0 = c - minSpan / 2; x1 = c + minSpan / 2; }
  if (y1 - y0 < minSpan) { const c = (y0 + y1) / 2; y0 = c - minSpan / 2; y1 = c + minSpan / 2; }
  const scale = Math.min((w * (1 - 2 * pad)) / (x1 - x0), (h * (1 - 2 * pad)) / (y1 - y0));
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  return (lat, lon) => { const [x, y] = merc(lat, lon); return [w / 2 + (x - cx) * scale, h / 2 + (y - cy) * scale]; };
}

export function pathD(line: Array<[number, number]>, proj: (lat: number, lon: number) => [number, number]): string {
  return line.map(([a, b], i) => { const [x, y] = proj(a, b); return `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`; }).join("");
}

/** Hour label from a place-local "YYYY-MM-DDTHH:MM" (never shifted by the viewer's own zone). */
export function hourOf(t: string, locale: string): string {
  const d = new Date(`${t.slice(0, 16)}:00Z`);
  return Number.isNaN(+d) ? t.slice(11, 16) : new Intl.DateTimeFormat(locale, { hour: "numeric", timeZone: "UTC" }).format(d);
}
export function weekdayOf(date: string, locale: string, style: "short" | "long" = "short"): string {
  const d = new Date(`${date}T12:00:00Z`);
  return Number.isNaN(+d) ? date : new Intl.DateTimeFormat(locale, { weekday: style, timeZone: "UTC" }).format(d);
}

/** Rounded to 3 decimals (~100 m): enough for weather and a starting point, less precise than the device knows. */
export const coarse = (v: number): string => (Math.round(v * 1000) / 1000).toFixed(3);
