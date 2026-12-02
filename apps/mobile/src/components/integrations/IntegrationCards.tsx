// Chat cards for the weather and maps tools on the Expo app (docs/INTEGRATIONS.md §3), the native twin of
// packages/ui components/integrations: a weather card, a schematic map (route line or numbered places, drawn here with
// react-native-svg: no map tiles, nothing about the user's places leaves the phone to draw it) and "Use my location".
// The result parsers are shared with the web (packages/ui components/integrations/parse.ts).
import type { ToolCall } from "@hermes/client";
import * as Location from "expo-location";
import { useMemo, useState } from "react";
import { Linking, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import Animated, { LinearTransition } from "react-native-reanimated";
import Svg, { Circle, G, Path, Rect, Text as SvgText } from "react-native-svg";
import {
  cardKind, coarse, hourOf, INTEGRATION_TOOLS, listingsOf, locationPurposeOf, mapOf, money, pathD, projector, weatherOf, weekdayOf,
  type Listing, type ListingSource, type Listings, type LocationPurpose, type MapCard as MapData, type SourceStatus, type StepParts, type TransitLeg,
  type Weather, type WxIcon,
} from "@time-ui/components/integrations/parse";
import { deviceLocale, tr, trf, trn } from "@/i18n";
import { colors, font, size, space, themed, type, weight } from "@/theme";
import type { IconName } from "../ui";
import { Button, Card, IconTile, tap } from "../ui";
import { useLive } from "../chat/live/context";
import { cardIn } from "../chat/anim";
import { Ionicons } from "@expo/vector-icons";

const WX: Record<WxIcon, [IconName, IconName]> = { // [day, night]
  clear: ["sunny-outline", "moon-outline"], partly: ["partly-sunny-outline", "cloudy-night-outline"], cloudy: ["cloudy-outline", "cloudy-outline"],
  fog: ["cloudy-outline", "cloudy-outline"], drizzle: ["rainy-outline", "rainy-outline"], rain: ["rainy-outline", "rainy-outline"],
  showers: ["rainy-outline", "rainy-outline"], sleet: ["snow-outline", "snow-outline"], snow: ["snow-outline", "snow-outline"],
  thunder: ["thunderstorm-outline", "thunderstorm-outline"],
};
// Route steps in the user's language: the English templates are the catalog keys (i18n/extra), as on the web (step.*).
const STEP: Record<string, string> = { depart: "Head {dir}", departOn: "Head {dir} on {road}", arrive: "Arrive at the destination", arriveLeft: "The destination is on the left", arriveRight: "The destination is on the right", turn: "Turn {turn}", turnOnto: "Turn {turn} onto {road}", keep: "Keep {turn}", keepOnto: "Keep {turn} onto {road}", roundaboutExit: "At the roundabout, take exit {exit}", roundaboutExitOnto: "At the roundabout, take exit {exit} onto {road}", roundabout: "Go through the roundabout", merge: "Merge", mergeOnto: "Merge onto {road}", ramp: "Take the ramp", rampOnto: "Take the ramp onto {road}", exitRamp: "Take the exit", exitRampOnto: "Take the exit onto {road}", cont: "Continue", contOnto: "Continue onto {road}", contTurn: "Continue {turn}" };
const DIR: Record<string, string> = { n: "north", ne: "northeast", e: "east", se: "southeast", s: "south", sw: "southwest", w: "west", nw: "northwest" };
const TURN: Record<string, string> = { left: "left", right: "right", slightLeft: "slightly left", slightRight: "slightly right", sharpLeft: "sharply left", sharpRight: "sharply right", straight: "straight", uturn: "around" };
function stepText(st: { text: string; m?: StepParts }): string {
  const m = st.m;
  const tpl = m && STEP[m.k];
  if (!m || !tpl) return st.text;
  return trf(tpl, { road: m.road ?? "", exit: m.exit ?? "", dir: m.dir && DIR[m.dir] ? tr(DIR[m.dir]!) : "", turn: m.turn && TURN[m.turn] ? tr(TURN[m.turn]!) : "" });
}

const COND: Record<WxIcon, string> = { clear: "Clear", partly: "Partly cloudy", cloudy: "Cloudy", fog: "Fog", drizzle: "Drizzle", rain: "Rain", showers: "Showers", sleet: "Sleet", snow: "Snow", thunder: "Thunderstorms" };
const MODE: Record<string, string> = { driving: "By car", walking: "On foot", cycling: "By bike", transit: "By transit" };
const deg = (v: number | undefined) => (v === undefined ? "–" : `${Math.round(v)}°`);
const wxIcon = (i: WxIcon, day = true): IconName => WX[i][day ? 0 : 1];
const short = (s: string) => s.split(",")[0]!.trim();

function resultOf(c: ToolCall): unknown {
  if (c.result?.json !== undefined) return c.result.json;
  const t = c.result?.text?.trim();
  if (!t) return undefined;
  const s = t.indexOf("{"), e = t.lastIndexOf("}");
  try { return JSON.parse(s >= 0 && e > s ? t.slice(s, e + 1) : t); } catch { return undefined; }
}

/** The finished weather / maps calls of one tool group as cards (newest answer wins; an answered ask disappears). */
export function IntegrationCards({ calls }: { calls: ToolCall[] }) {
  const nodes = useMemo(() => {
    const out: Array<[string, React.ReactNode]> = [];
    const seen = new Set<string>();
    let answered = false;
    for (const c of calls.filter((x) => x.status === "done" && INTEGRATION_TOOLS.has(x.name)).reverse()) {
      const r = resultOf(c);
      const kind = cardKind(r);
      if (kind === "weather") {
        const w = weatherOf(r);
        if (w && !seen.has(`wx:${w.location.name}`)) { seen.add(`wx:${w.location.name}`); out.push([`wx:${c.id}`, <WeatherCard key={c.id} w={w} />]); answered = true; }
      } else if (kind === "map") {
        const m = mapOf(r);
        if (m) { out.push([`map:${c.id}`, <MapCard key={c.id} m={m} />]); answered = true; }
      } else if (kind === "listings") {
        const l = listingsOf(r);
        if (l) { out.push([`ls:${c.id}`, <ListingsCard key={c.id} l={l} />]); answered = true; }
      } else if (kind === "location_ask" && !answered && !seen.has("ask")) {
        seen.add("ask");
        out.push([`ask:${c.id}`, <LocationAskCard key={c.id} purpose={locationPurposeOf(r) ?? "weather"} />]);
      }
    }
    return out.reverse().slice(-4);
  }, [calls]);
  if (!nodes.length) return null;
  return <>{nodes.map(([, n]) => n)}</>;
}

// ------------------------------------------------------------------------------------------------------------ weather
function WeatherCard({ w }: { w: Weather }) {
  const locale = deviceLocale();
  const c = w.current;
  const today = w.daily[0];
  const focus = w.focusDate ? w.daily.find((d) => d.date === w.focusDate) : undefined;
  const days = w.daily.slice(0, 7);
  const lo = Math.min(...days.map((d) => d.lo ?? Infinity));
  const hi = Math.max(...days.map((d) => d.hi ?? -Infinity));
  const spanT = Math.max(1, hi - lo);
  const facts = [
    c.feels !== undefined ? trf("Feels like {temp}", { temp: deg(c.feels) }) : null,
    c.wind !== undefined ? trf("Wind {speed} {unit} {dir}", { speed: c.wind, unit: w.units.wind, dir: c.wind_dir ?? "" }).trim() : null,
    c.humidity !== undefined ? trf("Humidity {pct}%", { pct: c.humidity }) : null,
  ].filter(Boolean).join(" · ");
  return (
    <Animated.View entering={cardIn()} style={styles.wrap} testID="weather-card">
      <Card>
        <View style={styles.head}>
          <IconTile icon={wxIcon(c.icon, c.is_day !== false)} size={32} color={c.icon === "clear" || c.icon === "partly" ? colors.warning : colors.accent} />
          <View style={styles.headText}>
            <Text style={styles.title} numberOfLines={2}>{w.location.name}</Text>
            <Text style={styles.sub} numberOfLines={1}>{tr(COND[c.icon])}{today ? ` · ${trf("H {hi} · L {lo}", { hi: deg(today.hi), lo: deg(today.lo) })}` : ""}</Text>
          </View>
          <Text style={styles.temp} accessibilityLabel={trf("Now {temp}", { temp: deg(c.temp) })}>{deg(c.temp)}</Text>
        </View>
        {facts ? <Text style={styles.facts}>{facts}</Text> : null}
        {focus ? (
          <View style={styles.focus} testID="weather-focus">
            <Ionicons name={wxIcon(focus.icon)} size={18} color={colors.accent} />
            <Text style={styles.focusText}>{`${weekdayOf(focus.date, locale, "long")} · ${tr(COND[focus.icon])} · ${trf("H {hi} · L {lo}", { hi: deg(focus.hi), lo: deg(focus.lo) })}`}</Text>
          </View>
        ) : null}
        {w.hourly.length ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.hours} contentContainerStyle={{ gap: 2 }} accessibilityLabel={tr("Next hours")}>
            {w.hourly.slice(0, 12).map((h, i) => (
              <View key={h.time} style={[styles.hour, i === 0 && styles.hourNow]}>
                <Text style={styles.hourT}>{i === 0 ? tr("Now") : hourOf(h.time, locale)}</Text>
                <Ionicons name={wxIcon(h.icon, h.is_day !== false)} size={20} color={colors.text} accessibilityLabel={tr(COND[h.icon])} />
                <Text style={styles.hourV}>{deg(h.temp)}</Text>
              </View>
            ))}
          </ScrollView>
        ) : null}
        {days.length > 1 ? (
          <View style={styles.rows} accessibilityLabel={tr("Next days")}>
            {days.map((d, i) => (
              <View key={d.date} style={[styles.day, i > 0 && styles.rowLine, d.date === w.focusDate && styles.dayOn]}>
                <Text style={styles.dayName} numberOfLines={1}>{i === 0 ? tr("Today") : weekdayOf(d.date, locale)}</Text>
                <Ionicons name={wxIcon(d.icon)} size={18} color={colors.text} accessibilityLabel={tr(COND[d.icon])} />
                <Text style={styles.dayLo}>{deg(d.lo)}</Text>
                <View style={styles.range}><View style={[styles.rangeOn, { left: `${(((d.lo ?? lo) - lo) / spanT) * 100}%`, width: `${Math.max(6, (((d.hi ?? hi) - (d.lo ?? lo)) / spanT) * 100)}%` }]} /></View>
                <Text style={styles.dayHi}>{deg(d.hi)}</Text>
              </View>
            ))}
          </View>
        ) : null}
        <View style={styles.foot}>
          <Text style={styles.note}>{[w.location.approximate ? tr("Based on your time zone") : null, w.source?.name ? trf("Source: {name} ({license})", { name: w.source.name, license: w.source.license ?? "" }) : null].filter(Boolean).join(" · ")}</Text>
          {w.askLocation ? <UseLocation purpose="weather" kind="secondary" /> : null}
        </View>
      </Card>
    </Animated.View>
  );
}

// --------------------------------------------------------------------------------------------------------------- map
const W = 640, H = 300;

function MapCard({ m }: { m: MapData }) {
  const [open, setOpen] = useState(false);
  const pts = useMemo<Array<[number, number]>>(() => [...m.line, ...m.markers.map((x) => [x.lat, x.lon] as [number, number])], [m]);
  const proj = useMemo(() => projector(pts, W, H), [pts]);
  const d = m.line.length > 1 ? pathD(m.line, proj) : "";
  const from = m.markers.find((x) => x.role === "origin");
  const to = m.markers.find((x) => x.role === "destination");
  const s = m.summary ?? {};
  const dur = s.duration_min === undefined ? s.duration : s.duration_min >= 60
    ? trf("{h} h {m} min", { h: Math.floor(s.duration_min / 60), m: String(s.duration_min % 60).padStart(2, "0") }) : trf("{m} min", { m: s.duration_min });
  const transit = m.legs.length > 0;
  const title = m.view === "route"
    ? transit && dur && s.depart && s.arrive ? `${dur} · ${s.depart}–${s.arrive}`
    : dur && s.distance_km !== undefined ? `${dur} · ${trf("{km} km", { km: s.distance_km })}` : s.straight_line_km !== undefined ? trf("{km} km in a straight line", { km: s.straight_line_km }) : tr("Route")
    : trn(m.places.length || m.markers.filter((x) => x.role === "place").length, "one:{n} place|other:{n} places");
  const sub = m.view === "route" ? [m.mode && MODE[m.mode] ? tr(MODE[m.mode]!) : null,
    transit && s.transfers !== undefined ? (s.transfers === 0 ? tr("No transfers") : trn(s.transfers, "one:{n} transfer|other:{n} transfers")) : null, from && to ? `${short(from.label)} → ${short(to.label)}` : null].filter(Boolean).join(" · ")
    : from ? trf("Near {place}", { place: short(from.label) }) : "";
  return (
    <Animated.View entering={cardIn()} style={styles.wrap} testID="map-card">
      <Card>
        <View style={styles.head}>
          <IconTile icon={m.view === "route" ? "navigate-outline" : "location-outline"} size={32} />
          <View style={styles.headText}>
            <Text style={styles.title} numberOfLines={1}>{title}</Text>
            {sub ? <Text style={styles.sub} numberOfLines={1}>{sub}</Text> : null}
          </View>
        </View>
        <View style={styles.map} accessible accessibilityRole="image" accessibilityLabel={trf("Map: {what}", { what: [title, sub].filter(Boolean).join(", ") })}>
          <Svg width="100%" height="100%" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="xMidYMid meet">
            <Rect width={W} height={H} fill={colors.hover} />
            {Array.from({ length: Math.ceil(W / 40) }, (_, i) => <Path key={`v${i}`} d={`M${i * 40} 0V${H}`} stroke={colors.hairline} strokeWidth={1} />)}
            {Array.from({ length: Math.ceil(H / 40) }, (_, i) => <Path key={`h${i}`} d={`M0 ${i * 40}H${W}`} stroke={colors.hairline} strokeWidth={1} />)}
            {d ? <><Path d={d} stroke={colors.surface} strokeWidth={11} fill="none" strokeLinecap="round" strokeLinejoin="round" /><Path d={d} stroke={colors.accent} strokeWidth={6} fill="none" strokeLinecap="round" strokeLinejoin="round" /></> : null}
            {!d && from && to ? (() => { const [x1, y1] = proj(from.lat, from.lon); const [x2, y2] = proj(to.lat, to.lon); return <Path d={`M${x1} ${y1}L${x2} ${y2}`} stroke={colors.accent} strokeWidth={4} strokeDasharray="2 10" strokeLinecap="round" />; })() : null}
            {m.markers.map((x, i) => {
              const [cx, cy] = proj(x.lat, x.lon);
              if (x.role === "origin") return <Circle key={i} cx={cx} cy={cy} r={9} fill={colors.surface} stroke={colors.accent} strokeWidth={5} />;
              if (x.role === "destination") return <G key={i}><Circle cx={cx} cy={cy} r={12} fill={colors.accent} stroke={colors.surface} strokeWidth={4} /><Circle cx={cx} cy={cy} r={4} fill={colors.surface} /></G>;
              return <G key={i}><Circle cx={cx} cy={cy} r={14} fill={colors.accent} stroke={colors.surface} strokeWidth={3} /><SvgText x={cx} y={cy + 5} fill="#fff" fontSize={15} fontWeight="600" textAnchor="middle">{String(x.n ?? i + 1)}</SvgText></G>;
            })}
          </Svg>
        </View>
        {transit ? <Legs legs={m.legs} /> : null}
        {m.places.length ? (
          <View style={styles.rows}>
            {m.places.map((p, i) => (
              <Pressable key={p.n} onPress={p.link ? () => { tap(); void Linking.openURL(p.link!); } : undefined} accessibilityRole={p.link ? "link" : undefined} style={[styles.row, i > 0 && styles.rowLine]}>
                <View style={styles.n}><Text style={styles.nText}>{p.n}</Text></View>
                <Text style={styles.rowText} numberOfLines={1}>{p.name}</Text>
                {p.open_now !== undefined ? <Text style={[styles.chip, p.open_now ? styles.chipOk : null]}>{tr(p.open_now ? "Open" : "Closed")}</Text> : null}
                {p.hours_today || p.distance_km !== undefined ? <Text style={styles.meta}>{[p.hours_today, p.distance_km !== undefined ? trf("{km} km", { km: p.distance_km }) : null].filter(Boolean).join(" · ")}</Text> : null}
              </Pressable>
            ))}
          </View>
        ) : null}
        {m.steps.length ? (
          <Animated.View layout={LinearTransition.springify().damping(20)} style={{ marginTop: space(3) }}>
            <Pressable onPress={() => { tap(); setOpen((v) => !v); }} accessibilityRole="button" accessibilityState={{ expanded: open }} style={styles.stepsToggle}>
              <Text style={styles.stepsLabel}>{trn(m.steps.length, "one:{n} step|other:{n} steps")}</Text>
              <Ionicons name={open ? "chevron-up" : "chevron-down"} size={16} color={colors.textDim} />
            </Pressable>
            {open ? (
              <View style={styles.rows}>
                {m.steps.map((st, i) => (
                  <View key={i} style={[styles.row, i > 0 && styles.rowLine]}>
                    <View style={styles.n}><Text style={styles.nText}>{i + 1}</Text></View>
                    <Text style={[styles.rowText, { flexShrink: 1 }]}>{stepText(st)}</Text>
                    {st.distance_m > 0 ? <Text style={styles.meta}>{st.distance_m >= 1000 ? trf("{km} km", { km: Math.round(st.distance_m / 100) / 10 }) : trf("{m} m", { m: st.distance_m })}</Text> : null}
                  </View>
                ))}
              </View>
            ) : null}
          </Animated.View>
        ) : null}
        <View style={styles.foot}>
          <Text style={styles.note}>{transit ? trf("Schedules from {source}; live delays may differ", { source: m.source ?? "Transitous" })
            : [m.view === "route" && s.duration ? tr("Without live traffic") : null, tr("© OpenStreetMap contributors")].filter(Boolean).join(" · ")}</Text>
          {m.link && m.appleLink ? <>
            <Button title={tr("Google Maps")} kind="secondary" size="md" icon="open-outline" onPress={() => void Linking.openURL(m.link!)} />
            <Button title={tr("Apple Maps")} kind="secondary" size="md" icon="open-outline" onPress={() => void Linking.openURL(m.appleLink!)} />
          </> : m.link ? <Button title={tr("Open in Maps")} kind="secondary" size="md" icon="open-outline" onPress={() => void Linking.openURL(m.link!)} /> : null}
        </View>
      </Card>
    </Animated.View>
  );
}

const LEG: Record<TransitLeg["mode"], string> = { walk: "Walk", bus: "Bus", subway: "Subway", tram: "Tram", rail: "Train", ferry: "Ferry", cable: "Cable car", transit: "Transit" };

/** Transit legs: walks muted, rides with their line's GTFS colour. */
function Legs({ legs }: { legs: TransitLeg[] }) {
  return (
    <View style={{ marginTop: space(3), gap: 2 }}>
      {legs.map((l, i) => (
        <View key={i} style={styles.leg}>
          {l.mode === "walk"
            ? <View style={styles.legIcon}><Ionicons name="walk-outline" size={16} color={colors.textDim} /></View>
            : <Text style={[styles.route, l.color ? { backgroundColor: l.color, color: l.text_color ?? "#fff" } : null]}>{l.route ?? tr(LEG[l.mode])}</Text>}
          <View style={{ flex: 1, minWidth: 0 }}>
            {l.mode === "walk"
              ? <Text style={styles.meta} numberOfLines={1}>{trf("Walk {m} min", { m: l.duration_min })}{l.to ? ` · ${l.to}` : ""}</Text>
              : <>
                <Text style={styles.legTitle}>{tr(LEG[l.mode])}{l.headsign ? ` · ${trf("toward {place}", { place: l.headsign })}` : ""}</Text>
                <Text style={styles.meta}>{[l.from && l.to ? `${l.from} → ${l.to}` : null, l.stops ? trn(l.stops, "one:{n} stop|other:{n} stops") : null, trf("{m} min", { m: l.duration_min })].filter(Boolean).join(" · ")}</Text>
              </>}
          </View>
          {l.depart ? <Text style={styles.meta}>{l.depart}</Text> : null}
        </View>
      ))}
    </View>
  );
}

// ---------------------------------------------------------------------------------------------------------- listings
const SOURCE_NAME: Record<ListingSource, string> = { facebook: "Facebook Marketplace", kijiji: "Kijiji", craigslist: "Craigslist", ebay: "eBay" };
const STATUS: Record<Exclude<SourceStatus, "ok">, string> = { no_browser: "needs your browser", browser_offline: "browser offline", login_required: "sign in needed", blocked: "blocked", error: "didn't load", skipped: "skipped" };
const CONDITION: Record<NonNullable<Listing["condition"]>, string> = { new: "New", open_box: "Open box", like_new: "Like new", refurbished: "Refurbished", excellent: "Excellent", very_good: "Very good", good: "Good", used: "Used", fair: "Fair", poor: "Poor", for_parts: "For parts" };

function ListingsCard({ l }: { l: Listings }) {
  const locale = deviceLocale();
  const cur = l.market.currency;
  const title = [trn(l.listings.length, "one:{n} listing|other:{n} listings"), l.market.median !== undefined ? trf("median {price}", { price: money(l.market.median, cur, locale) }) : null].filter(Boolean).join(" · ");
  const newLine = l.market.new_price === undefined ? null : l.market.new_source
    ? trf("New at {store}: {price}", { store: l.market.new_source, price: money(l.market.new_price, cur, locale) }) : trf("New: {price}", { price: money(l.market.new_price, cur, locale) });
  return (
    <Animated.View entering={cardIn()} style={styles.wrap} testID="listings-card">
      <Card>
        <View style={styles.head}>
          <IconTile icon="pricetag-outline" size={32} />
          <View style={styles.headText}>
            <Text style={styles.title} numberOfLines={1}>{title}</Text>
            <Text style={styles.sub} numberOfLines={1}>{l.near ? trf("{query} near {place}", { query: l.query, place: short(l.near) }) : l.query}</Text>
          </View>
        </View>
        {newLine ? <Text style={styles.facts}>{newLine}</Text> : null}
        {l.listings.length ? (
          <View style={styles.rows}>
            {l.listings.map((x, i) => {
              const km = x.distance_km === undefined ? null : x.distance_approx ? trf("~{km} km", { km: x.distance_km }) : trf("{km} km", { km: x.distance_km });
              const meta = [SOURCE_NAME[x.source], x.location && !km ? x.location : null, km, x.condition ? tr(CONDITION[x.condition]) : null,
                x.vs_new_pct !== undefined && x.vs_new_pct > 0 ? trf("{pct}% under new", { pct: x.vs_new_pct }) : null].filter(Boolean).join(" · ");
              return (
                <Pressable key={`${x.source}:${x.rank}`} onPress={x.url ? () => { tap(); void Linking.openURL(x.url!); } : undefined} accessibilityRole={x.url ? "link" : undefined}
                  style={[styles.row, { alignItems: "flex-start" }, i > 0 && styles.rowLine]}>
                  <View style={[styles.n, { marginTop: 1 }]}><Text style={styles.nText}>{x.rank}</Text></View>
                  <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                    <Text style={[styles.rowText, { fontWeight: weight.medium }]} numberOfLines={2}>{x.title}</Text>
                    <Text style={styles.meta}>{meta}</Text>
                    {x.flags.length ? <Text style={styles.flag}>{x.flags[0]}{x.flags.length > 1 ? ` ${trf("+{count} more", { count: x.flags.length - 1 })}` : ""}</Text> : null}
                  </View>
                  <View style={{ alignItems: "flex-end" }}>
                    <Text style={styles.price}>{money(x.price, x.currency ?? cur, locale)}</Text>
                    {x.shipping ? <Text style={styles.meta}>{trf("+{price} shipping", { price: money(x.shipping, x.currency ?? cur, locale) })}</Text> : null}
                  </View>
                </Pressable>
              );
            })}
          </View>
        ) : <Text style={[styles.sub, { marginTop: space(3) }]}>{tr("No listings matched.")}</Text>}
        {l.sources.length ? (
          <View style={[styles.foot, { justifyContent: "flex-start", gap: 6 }]}>
            {l.sources.map((so) => (
              <Text key={so.id} style={[styles.chip, so.status === "ok" ? styles.chipOk : ["no_browser", "browser_offline", "login_required"].includes(so.status) ? styles.chipWarn : null]}>
                {SOURCE_NAME[so.id]} · {so.status === "ok" ? so.read ?? 0 : tr(STATUS[so.status])}
              </Text>
            ))}
          </View>
        ) : null}
      </Card>
    </Animated.View>
  );
}

// ---------------------------------------------------------------------------------------------------- location consent
type GeoState = "idle" | "locating" | "denied" | "unavailable" | "sent";

function UseLocation({ purpose, kind = "primary" }: { purpose: LocationPurpose; kind?: "primary" | "secondary" }) {
  const { send, streaming } = useLive();
  const [st, setSt] = useState<GeoState>("idle");
  const go = async () => {
    tap();
    if (!send) { setSt("unavailable"); return; }
    setSt("locating");
    try {
      const perm = await Location.requestForegroundPermissionsAsync();
      if (!perm.granted) { setSt("denied"); return; }
      const pos = (await Location.getLastKnownPositionAsync({ maxAge: 600_000 })) ?? (await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }));
      send(trf(purpose === "maps" ? "My location as the starting point: {lat}, {lon} (shared from this device)" : "My location for the weather: {lat}, {lon} (shared from this device)",
        { lat: coarse(pos.coords.latitude), lon: coarse(pos.coords.longitude) }));
      setSt("sent");
    } catch { setSt("unavailable"); }
  };
  if (st === "sent") return <View style={styles.sent} accessibilityLiveRegion="polite"><Ionicons name="checkmark-circle" size={16} color={colors.success} /><Text style={styles.sentText}>{tr("Location shared")}</Text></View>;
  const note = st === "denied" ? tr("Location is off for Vixi. Type your city instead.") : st === "unavailable" ? tr("This device can't share its location. Type your city instead.") : null;
  return (
    <View style={styles.loc}>
      {note ? <Text style={styles.note} accessibilityLiveRegion="polite">{note}</Text> : null}
      <Button title={st === "locating" ? tr("Finding you…") : tr("Use my location")} kind={kind} size="md" icon="locate-outline" busy={st === "locating"} disabled={streaming} onPress={() => void go()} testID="use-location" />
    </View>
  );
}

function LocationAskCard({ purpose }: { purpose: LocationPurpose }) {
  return (
    <Animated.View entering={cardIn()} style={styles.wrap} testID="location-ask-card">
      <Card>
        <View style={styles.head}>
          <IconTile icon="locate-outline" size={32} />
          <View style={styles.headText}>
            <Text style={styles.title}>{tr("Share your location?")}</Text>
            <Text style={styles.sub}>{tr(purpose === "maps" ? "To start the route from where you are." : "For the weather where you are.")}</Text>
          </View>
        </View>
        <Text style={[styles.note, { marginTop: space(3) }]}>{tr("Your device asks first. Vixi gets it once, rounded to about 100 m.")}</Text>
        <View style={styles.foot}><UseLocation purpose={purpose} /></View>
      </Card>
    </Animated.View>
  );
}

const styles = themed(() => StyleSheet.create({
  wrap: { marginTop: space(1), marginBottom: space(2) },
  head: { flexDirection: "row", alignItems: "center", gap: space(3) },
  headText: { flex: 1, minWidth: 0 },
  title: { ...type.heading },
  sub: { ...type.small, marginTop: 2 },
  temp: { fontSize: 34, lineHeight: 38, fontWeight: weight.regular, color: colors.text, fontFamily: font.display, fontVariant: ["tabular-nums"] },
  facts: { fontSize: size.label, lineHeight: 18, color: colors.textDim, fontFamily: font.text, marginTop: space(3) },
  focus: { flexDirection: "row", alignItems: "center", gap: space(2), marginTop: space(3), paddingHorizontal: space(3), paddingVertical: space(2), borderRadius: 12, backgroundColor: colors.accentSoft },
  focusText: { flex: 1, fontSize: size.ui, lineHeight: 20, color: colors.text, fontFamily: font.text },
  hours: { marginTop: space(3), marginHorizontal: -4 },
  hour: { width: 48, alignItems: "center", gap: 6, paddingVertical: space(2), borderRadius: 10 },
  hourNow: { backgroundColor: colors.hover },
  hourT: { fontSize: size.caption, color: colors.textDim, fontFamily: font.text },
  hourV: { fontSize: size.ui, fontWeight: weight.medium, color: colors.text, fontFamily: font.text, fontVariant: ["tabular-nums"] },
  rows: { marginTop: space(3), borderRadius: 12, backgroundColor: colors.hover, overflow: "hidden" },
  rowLine: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  day: { flexDirection: "row", alignItems: "center", gap: space(2), minHeight: 44, paddingHorizontal: space(3) },
  dayOn: { backgroundColor: colors.pressed },
  dayName: { width: 48, fontSize: size.ui, fontWeight: weight.medium, color: colors.text, fontFamily: font.text },
  dayLo: { width: 34, textAlign: "right", fontSize: size.ui, color: colors.textDim, fontFamily: font.text, fontVariant: ["tabular-nums"] },
  dayHi: { width: 34, textAlign: "right", fontSize: size.ui, color: colors.text, fontFamily: font.text, fontVariant: ["tabular-nums"] },
  range: { flex: 1, height: 4, borderRadius: 2, backgroundColor: colors.hairline, overflow: "hidden" },
  rangeOn: { position: "absolute", top: 0, bottom: 0, borderRadius: 2, backgroundColor: colors.accent },
  map: { marginTop: space(3), width: "100%", aspectRatio: W / H, borderRadius: 12, overflow: "hidden" },
  row: { flexDirection: "row", alignItems: "center", gap: space(3), minHeight: 44, paddingHorizontal: space(3), paddingVertical: space(2) },
  rowText: { flex: 1, fontSize: size.ui, lineHeight: 20, color: colors.text, fontFamily: font.text },
  meta: { fontSize: size.label, color: colors.textDim, fontFamily: font.text, fontVariant: ["tabular-nums"] },
  n: { width: 20, height: 20, borderRadius: 10, backgroundColor: colors.accent, alignItems: "center", justifyContent: "center" },
  nText: { color: "#fff", fontSize: 11, fontWeight: weight.semibold, fontFamily: font.text },
  stepsToggle: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", minHeight: 36 },
  stepsLabel: { fontSize: size.ui, fontWeight: weight.medium, color: colors.text, fontFamily: font.text },
  foot: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "flex-end", gap: space(2), marginTop: space(4) },
  note: { flex: 1, minWidth: 140, fontSize: size.label, lineHeight: 18, color: colors.textDim, fontFamily: font.text },
  loc: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "flex-end", gap: space(2), flexShrink: 1 },
  sent: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 36 },
  sentText: { fontSize: size.ui, color: colors.textDim, fontFamily: font.text },
  chip: { overflow: "hidden", borderRadius: 11, paddingHorizontal: 8, paddingVertical: 3, fontSize: size.caption, fontWeight: weight.semibold, color: colors.textDim, backgroundColor: colors.hover, fontFamily: font.text },
  chipOk: { color: colors.successText, backgroundColor: colors.successSoft },
  chipWarn: { color: colors.warnText, backgroundColor: colors.warnSoft },
  leg: { flexDirection: "row", alignItems: "center", gap: space(2), minHeight: 40, paddingVertical: 4 },
  legIcon: { width: 36, alignItems: "center" },
  route: { minWidth: 36, overflow: "hidden", textAlign: "center", borderRadius: 7, paddingHorizontal: 7, paddingVertical: 3, fontSize: size.label, fontWeight: weight.semibold, color: "#fff", backgroundColor: colors.accent, fontFamily: font.text, fontVariant: ["tabular-nums"] },
  legTitle: { fontSize: size.ui, lineHeight: 20, fontWeight: weight.medium, color: colors.text, fontFamily: font.text },
  flag: { fontSize: size.caption, lineHeight: 16, color: colors.warnText, fontFamily: font.text },
  price: { fontSize: size.ui, fontWeight: weight.semibold, color: colors.text, fontFamily: font.text, fontVariant: ["tabular-nums"] },
}));
