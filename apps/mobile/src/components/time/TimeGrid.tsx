// The Day / 3-day / Week time grid (docs/TIME.md §7.1) in React Native: hour rows, overlap columns (the shared UI's
// layout math), the all-day lane, working-hours shading, a now line, and direct manipulation with
// react-native-gesture-handler + Reanimated:
//   tap empty space → new event there · long-press + drag on empty space → new event over that range
//   tap an event → its sheet · long-press + drag an event → move (across days too) · drag its bottom grip → resize
// Ghost blocks (plan my day, find time) draw dashed; Vixi AI occurrences draw as slim sparkle chips.
import type { AiOccurrenceDto, CalendarDto, EventDto } from "@hermes/client";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { Gesture, GestureDetector, ScrollView } from "react-native-gesture-handler";
import Animated, { useAnimatedStyle, useSharedValue } from "react-native-reanimated";
import { Ionicons } from "@expo/vector-icons";
import type { Ghost } from "@time-ui/lib/time-store";
import { DAY_MIN, MIN, addDays, dayKey, fmtHour, fmtTime, fmtWeekday, fmtDayNum, hmToMin, isSameDay, minutesOfDay, startOfDay } from "@time-ui/components/calendar/dates";
import { conflictIds, createRange, daySegments, eventSpan, inAllDayLane, isRecurring, laneRows, layoutColumns, SNAP_MIN } from "@time-ui/components/calendar/layout";
import { haptics } from "@/lib/haptics";
import { colors, font, radius, size, themed, weight } from "@/theme";

export const HOUR_PX = 52;
const GUTTER = 48;
const LANE_ROW = 22;

export interface GridProps {
  days: Date[];
  events: EventDto[];
  calendars: CalendarDto[];
  occurrences: AiOccurrenceDto[];
  ghosts: Ghost[];
  workStart: string; workEnd: string; workDays: number[];
  onOpen: (e: EventDto) => void;
  onOpenOccurrence: (o: AiOccurrenceDto) => void;
  onOpenGhost: (g: Ghost) => void;
  /** New event over [start, end) (ms). */
  onCreate: (start: number, end: number) => void;
  onMove: (e: EventDto, start: number, end: number) => void;
  onSelectDay?: (d: Date) => void;
}

export const colorOf = (e: Pick<EventDto, "color" | "calendarId">, cals: CalendarDto[]) => e.color ?? cals.find((c) => c.id === e.calendarId)?.color ?? colors.accent;
const snapMin = (m: number) => Math.max(0, Math.min(DAY_MIN, Math.round(m / SNAP_MIN) * SNAP_MIN));

export const TimeGrid = memo(function TimeGrid(p: GridProps) {
  const { width } = useWindowDimensions();
  const colW = (Math.min(width, 900) - GUTTER) / p.days.length;
  const scroll = useRef<{ scrollTo(o: { y: number; animated?: boolean }): void } | null>(null);
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 60_000); return () => clearInterval(t); }, []);

  // Scroll so the morning (or now) is in view once per mount.
  const scrolled = useRef(false);
  useEffect(() => {
    if (scrolled.current) return;
    scrolled.current = true;
    const today = p.days.some((d) => isSameDay(d, Date.now()));
    const min = today ? Math.max(0, minutesOfDay(Date.now()) - 90) : hmToMin(p.workStart, 8 * 60) - 30;
    setTimeout(() => scroll.current?.scrollTo({ y: (min / 60) * HOUR_PX, animated: false }), 0);
  }, [p.days, p.workStart]);

  const timed = useMemo(() => p.events.filter((e) => !inAllDayLane(e)), [p.events]);
  const allDay = useMemo(() => p.events.filter((e) => inAllDayLane(e)), [p.events]);
  const conflicts = useMemo(() => conflictIds(timed.map((e) => ({ id: e.id, ...eventSpan(e) }))), [timed]);

  // Per day: segments + overlap columns.
  const placed = useMemo(() => p.days.map((d) => {
    const segs = timed.flatMap((e) => daySegments({ ...eventSpan(e), e }, [d]));
    const cols = layoutColumns(segs.map((s) => ({ id: s.item.e.id, start: s.startMin * MIN, end: s.endMin * MIN })));
    return segs.map((s) => ({ seg: s, pl: cols.get(s.item.e.id)! }));
  }), [p.days, timed]);
  const lane = useMemo(() => laneRows(allDay.map((e) => ({ id: e.id, e, ...eventSpan(e) })), p.days), [allDay, p.days]);
  const laneH = lane.length ? (Math.max(...lane.map((l) => l.row)) + 1) * LANE_ROW + 6 : 0;

  // Create preview (shared values driven from the JS-thread gesture callbacks).
  const cv = useSharedValue(0), cTop = useSharedValue(0), cH = useSharedValue(0), cLeft = useSharedValue(0);
  const cStyle = useAnimatedStyle(() => ({ opacity: cv.value, top: cTop.value, height: cH.value, left: cLeft.value }));
  const anchor = useRef<{ day: number; min: number } | null>(null);
  const at = (x: number, y: number) => ({ day: Math.max(0, Math.min(p.days.length - 1, Math.floor((x - GUTTER) / colW))), min: (y / HOUR_PX) * 60 });
  const create = (day: number, a: number, b: number, dflt = 30) => {
    const r = createRange(a, b, dflt);
    const base = +startOfDay(p.days[day]!);
    p.onCreate(base + r.startMin * MIN, base + r.endMin * MIN);
  };
  const bg = Gesture.Exclusive(
    Gesture.Pan().runOnJS(true).activateAfterLongPress(380)
      .onStart((e) => {
        const s = at(e.x, e.y);
        anchor.current = { day: s.day, min: Math.floor(s.min / SNAP_MIN) * SNAP_MIN };
        haptics.tap();
        cLeft.value = GUTTER + s.day * colW + 2; cTop.value = (anchor.current.min / 60) * HOUR_PX; cH.value = HOUR_PX / 2; cv.value = 1;
      })
      .onUpdate((e) => {
        const a = anchor.current; if (!a) return;
        const m = snapMin((e.y / HOUR_PX) * 60);
        const lo = Math.min(a.min, m), hi = Math.max(a.min + SNAP_MIN, m);
        cTop.value = (lo / 60) * HOUR_PX; cH.value = ((hi - lo) / 60) * HOUR_PX;
      })
      .onEnd((e) => { const a = anchor.current; if (a) create(a.day, a.min, snapMin((e.y / HOUR_PX) * 60)); })
      .onFinalize(() => { cv.value = 0; anchor.current = null; }),
    Gesture.Tap().runOnJS(true).onEnd((e, ok) => { if (!ok) return; const s = at(e.x, e.y); create(s.day, s.min, s.min); }),
  );

  const ws = hmToMin(p.workStart, 9 * 60), we = hmToMin(p.workEnd, 17 * 60);
  const nowIdx = p.days.findIndex((d) => isSameDay(d, now));

  return (
    <View style={{ flex: 1 }}>
      {/* day headers */}
      {p.days.length > 1 ? (
        <View style={[s.headRow, { paddingLeft: GUTTER }]}>
          {p.days.map((d) => {
            const today = isSameDay(d, now);
            return (
              <Text key={dayKey(d)} onPress={p.onSelectDay ? () => p.onSelectDay!(d) : undefined} style={[s.head, { width: colW }]} numberOfLines={1} maxFontSizeMultiplier={1.3}
                accessibilityRole={p.onSelectDay ? "button" : "header"}>
                <Text style={today ? { color: colors.accentStrong } : undefined}>{fmtWeekday(d)} </Text>
                <Text style={[s.headNum, today && { color: colors.accentStrong }]}>{fmtDayNum(d)}</Text>
              </Text>
            );
          })}
        </View>
      ) : null}
      {/* all-day lane */}
      {laneH ? (
        <View style={{ height: laneH, marginLeft: GUTTER, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border }}>
          {lane.map((l) => {
            return (
              <Text key={l.item.id} onPress={() => p.onOpen(l.item.e)} numberOfLines={1} accessibilityRole="button"
                style={[s.laneItem, { top: 3 + l.row * LANE_ROW, left: l.startCol * colW + 1, width: (l.endCol - l.startCol + 1) * colW - 2 }]}>
                {l.item.e.title}
              </Text>
            );
          })}
        </View>
      ) : null}
      <ScrollView ref={scroll as never} showsVerticalScrollIndicator={false} contentContainerStyle={{ height: 24 * HOUR_PX + 12 }}>
        <GestureDetector gesture={bg}>
          <View style={{ height: 24 * HOUR_PX, marginTop: 6 }} accessibilityLabel="Calendar grid. Tap a time to add an event.">
            {/* working hours */}
            {p.days.map((d, i) => p.workDays.includes(d.getDay()) ? (
              <View key={`w${i}`} pointerEvents="none" style={{ position: "absolute", left: GUTTER + i * colW, width: colW, top: (ws / 60) * HOUR_PX, height: ((we - ws) / 60) * HOUR_PX, backgroundColor: colors.surface }} />
            ) : null)}
            {/* hour lines + labels */}
            {Array.from({ length: 24 }, (_, h) => (
              <View key={h} pointerEvents="none" style={{ position: "absolute", top: h * HOUR_PX, left: 0, right: 0, flexDirection: "row", alignItems: "flex-start" }}>
                <Text style={s.hour} numberOfLines={1} maxFontSizeMultiplier={1.2}>{h ? fmtHour(new Date(2000, 0, 1, h)) : ""}</Text>
                <View style={s.hourLine} />
              </View>
            ))}
            {/* day separators */}
            {p.days.map((_, i) => i ? <View key={`s${i}`} pointerEvents="none" style={[s.daySep, { left: GUTTER + i * colW }]} /> : null)}
            {/* AI occurrences */}
            {p.occurrences.map((o) => {
              const t = Date.parse(o.at);
              const di = p.days.findIndex((d) => isSameDay(d, t));
              if (di < 0) return null;
              return (
                <Text key={`${o.automationId}${o.at}`} onPress={() => p.onOpenOccurrence(o)} numberOfLines={1} accessibilityRole="button" accessibilityLabel={`Vixi task ${o.name} at ${fmtTime(t)}`}
                  style={[s.occ, { top: (minutesOfDay(t) / 60) * HOUR_PX, left: GUTTER + di * colW + colW * 0.45, width: colW * 0.55 - 3 }]}>
                  ✦ {o.name}
                </Text>
              );
            })}
            {/* ghosts */}
            {p.ghosts.map((g) => {
              const a = Date.parse(g.start), b = Date.parse(g.end);
              const di = p.days.findIndex((d) => isSameDay(d, a));
              if (di < 0) return null;
              return (
                <Text key={g.id} onPress={() => p.onOpenGhost(g)} numberOfLines={2} accessibilityRole="button" accessibilityLabel={`Suggested: ${g.title}`}
                  style={[s.ghost, { top: (minutesOfDay(a) / 60) * HOUR_PX, height: Math.max(18, ((b - a) / 3_600_000) * HOUR_PX - 2), left: GUTTER + di * colW + 2, width: colW - 4 }]}>
                  {g.title}
                </Text>
              );
            })}
            {/* events */}
            {placed.map((list, di) => list.map(({ seg, pl }) => (
              <EventBlock key={`${seg.item.e.id}@${di}`} e={seg.item.e} conflict={conflicts.has(seg.item.e.id)}
                top={(seg.startMin / 60) * HOUR_PX} height={Math.max(18, ((seg.endMin - seg.startMin) / 60) * HOUR_PX - 2)}
                left={GUTTER + di * colW + (pl.col / pl.cols) * colW + 1} width={(pl.span / pl.cols) * colW - 3} colW={colW} dayCount={p.days.length} dayIndex={di}
                draggable={seg.item.e.editable && !seg.startsBefore && !seg.endsAfter}
                onOpen={p.onOpen} onMove={p.onMove} />
            )))}
            {/* create preview */}
            <Animated.View pointerEvents="none" style={[s.preview, { width: colW - 4 }, cStyle]} />
            {/* now */}
            {nowIdx >= 0 ? (
              <View pointerEvents="none" style={[s.now, { top: (minutesOfDay(now) / 60) * HOUR_PX, left: GUTTER + nowIdx * colW - 4, width: colW + 4 }]}>
                <View style={s.nowDot} /><View style={s.nowLine} />
              </View>
            ) : null}
          </View>
        </GestureDetector>
      </ScrollView>
    </View>
  );
});

function EventBlock({ e, conflict, top, height, left, width, colW, dayCount, dayIndex, draggable, onOpen, onMove }: {
  e: EventDto; conflict: boolean; top: number; height: number; left: number; width: number; colW: number; dayCount: number; dayIndex: number;
  draggable: boolean; onOpen: (e: EventDto) => void; onMove: (e: EventDto, start: number, end: number) => void;
}) {
  const tx = useSharedValue(0), ty = useSharedValue(0), dh = useSharedValue(0), lift = useSharedValue(0);
  const st = useAnimatedStyle(() => ({ transform: [{ translateX: tx.value }, { translateY: ty.value }, { scale: 1 + lift.value * 0.02 }], height: height + dh.value, zIndex: lift.value ? 10 : 1, opacity: 1 - lift.value * 0.1 }));
  const span = eventSpan(e);
  const commitMove = (dx: number, dy: number) => {
    const days = Math.max(-dayIndex, Math.min(dayCount - 1 - dayIndex, Math.round(dx / colW)));
    const mins = Math.round(((dy / HOUR_PX) * 60) / SNAP_MIN) * SNAP_MIN;
    if (!days && !mins) return;
    const s0 = +addDays(span.start, days) + mins * MIN;
    onMove(e, s0, s0 + (span.end - span.start));
  };
  const commitResize = (dy: number) => {
    const mins = Math.round(((dy / HOUR_PX) * 60) / SNAP_MIN) * SNAP_MIN;
    if (!mins) return;
    onMove(e, span.start, Math.max(span.start + SNAP_MIN * MIN, span.end + mins * MIN));
  };
  const reset = () => { tx.value = 0; ty.value = 0; dh.value = 0; lift.value = 0; };
  const move = Gesture.Pan().runOnJS(true).enabled(draggable).activateAfterLongPress(250)
    .onStart(() => { haptics.tap(); lift.value = 1; })
    .onUpdate((g) => { tx.value = Math.round(g.translationX / colW) * colW; ty.value = (snapMin(Math.abs((g.translationY / HOUR_PX) * 60)) / 60) * HOUR_PX * Math.sign(g.translationY); })
    .onEnd((g) => commitMove(g.translationX, g.translationY))
    .onFinalize(reset);
  const tap = Gesture.Tap().runOnJS(true).onEnd((_g, ok) => { if (ok) onOpen(e); });
  const resize = Gesture.Pan().runOnJS(true).enabled(draggable).activateAfterLongPress(150)
    .onStart(() => { haptics.tap(); lift.value = 1; })
    .onUpdate((g) => { dh.value = Math.max(-height + 16, (snapMin(Math.abs((g.translationY / HOUR_PX) * 60)) / 60) * HOUR_PX * Math.sign(g.translationY)); })
    .onEnd((g) => commitResize(g.translationY))
    .onFinalize(reset);
  const short = height < 34;
  const narrow = width < 72; // fanned-out overlaps in 3-day/week: one line with an ellipsis, never a word broken across lines
  const label = `${e.title}, ${fmtTime(span.start)} to ${fmtTime(span.end)}${isRecurring(e) ? ", repeats" : ""}${e.syncState !== "synced" ? ", not saved yet" : ""}`;
  return (
    <GestureDetector gesture={Gesture.Exclusive(move, tap)}>
      <Animated.View accessible accessibilityRole="button" accessibilityLabel={label} accessibilityHint={draggable ? "Long-press and drag to move" : undefined}
        style={[s.block, { top, left, width }, e.myResponse === "needsAction" && s.tentative, st]}>
        <Text style={[s.blockTitle, e.myResponse === "needsAction" && { color: colors.text }, { paddingRight: (conflict ? 10 : 0) + (e.conferenceUrl && !short ? 14 : 0) }]} numberOfLines={short || narrow ? 1 : 2}>{e.title || "(no title)"}{short ? `  ${fmtTime(span.start)}` : ""}</Text>
        {!short ? <Text style={s.blockTime} numberOfLines={1}>{fmtTime(span.start)}{e.location ? ` · ${e.location}` : ""}</Text> : null}
        {e.syncState !== "synced" ? <View style={[s.sync, e.syncState === "error" && { backgroundColor: colors.danger }]} /> : null}
        {conflict ? <View style={s.conflict} /> : null}
        {e.conferenceUrl && !short ? <Ionicons name="videocam-outline" size={12} color={colors.accentStrong} style={{ position: "absolute", right: conflict ? 14 : 4, top: 4 }} /> : null}
        {draggable && height >= 28 ? (
          <GestureDetector gesture={resize}>
            <View style={s.grip} accessibilityElementsHidden importantForAccessibility="no-hide-descendants"><View style={s.gripBar} /></View>
          </GestureDetector>
        ) : null}
      </Animated.View>
    </GestureDetector>
  );
}

const s = themed(() => StyleSheet.create({
  headRow: { flexDirection: "row", paddingVertical: 6, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  head: { textAlign: "center", fontSize: size.caption, color: colors.textDim, fontFamily: font.text },
  headNum: { fontWeight: weight.semibold, color: colors.text },
  hour: { width: GUTTER - 2, marginTop: -8, textAlign: "right", paddingRight: 6, fontSize: size.caption, lineHeight: 16, color: colors.textDim, fontFamily: font.text, fontVariant: ["tabular-nums"] },
  hourLine: { flex: 1, height: StyleSheet.hairlineWidth, backgroundColor: colors.border },
  daySep: { position: "absolute", top: 0, bottom: 0, width: StyleSheet.hairlineWidth, backgroundColor: colors.border },
  // One look for every event: the soft accent fill with accent text (no coloured edges).
  block: { position: "absolute", borderRadius: radius.sm, paddingHorizontal: 6, paddingVertical: 3, overflow: "hidden", backgroundColor: colors.accentSoft },
  conflict: { position: "absolute", right: 4, top: 5, width: 6, height: 6, borderRadius: 3, backgroundColor: colors.danger },
  tentative: { backgroundColor: colors.hover, borderStyle: "dashed", borderWidth: 1, borderColor: colors.borderStrong },
  blockTitle: { fontSize: size.caption, lineHeight: 16, fontWeight: weight.semibold, color: colors.accentStrong, fontFamily: font.text },
  blockTime: { fontSize: size.caption, lineHeight: 16, color: colors.accentStrong, opacity: 0.8, fontFamily: font.text },
  sync: { position: "absolute", right: 4, bottom: 4, width: 6, height: 6, borderRadius: 3, backgroundColor: colors.warning },
  grip: { position: "absolute", left: 0, right: 0, bottom: 0, height: 12, alignItems: "center", justifyContent: "flex-end", paddingBottom: 2 },
  gripBar: { width: 16, height: 3, borderRadius: 2, backgroundColor: colors.pressed },
  laneItem: { position: "absolute", height: LANE_ROW - 3, borderRadius: radius.xs, paddingHorizontal: 6, fontSize: size.caption, lineHeight: LANE_ROW - 3, fontWeight: weight.medium, color: colors.accentStrong, backgroundColor: colors.accentSoft, overflow: "hidden", fontFamily: font.text },
  occ: { position: "absolute", height: 18, borderRadius: radius.xs, backgroundColor: colors.hover, paddingHorizontal: 6, fontSize: size.caption, lineHeight: 18, color: colors.textDim, overflow: "hidden", fontFamily: font.text },
  ghost: { position: "absolute", borderRadius: radius.sm, borderWidth: 1, borderStyle: "dashed", borderColor: colors.borderStrong, backgroundColor: colors.hover, paddingHorizontal: 6, paddingVertical: 3, fontSize: size.caption, lineHeight: 16, color: colors.text, fontWeight: weight.medium, overflow: "hidden", fontFamily: font.text },
  preview: { position: "absolute", borderRadius: radius.sm, backgroundColor: colors.accentSoft, borderWidth: 1, borderColor: colors.accent },
  now: { position: "absolute", height: 10, marginTop: -5, flexDirection: "row", alignItems: "center" },
  nowDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.danger },
  nowLine: { flex: 1, height: 1.5, backgroundColor: colors.danger },
}));
