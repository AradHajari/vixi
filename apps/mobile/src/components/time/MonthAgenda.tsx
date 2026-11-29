// Month grid and Agenda list for the Expo Calendar tab. Tap a month day → its Day view; tap an agenda row → the event.
import type { CalendarDto, EventDto } from "@hermes/client";
import { memo, useMemo } from "react";
import { SectionList, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { dayKey, fmtDayNum, fmtLongDay, fmtTimeRange, fmtWeekday, isSameDay } from "@time-ui/components/calendar/dates";
import { eventSpan } from "@time-ui/components/calendar/layout";
import { tr, trn } from "@/i18n";
import { Empty, Press } from "@/components/ui";
import { colors, font, size, space, themed, weight } from "@/theme";

const byStart = (a: EventDto, b: EventDto) => eventSpan(a).start - eventSpan(b).start;

/** Events touching each local day of `days`, keyed by dayKey. */
function perDay(days: Date[], events: EventDto[]): Map<string, EventDto[]> {
  const m = new Map<string, EventDto[]>(days.map((d) => [dayKey(d), []]));
  for (const e of events) {
    const { start, end } = eventSpan(e);
    for (const d of days) {
      const a = new Date(d).setHours(0, 0, 0, 0), b = a + 86_400_000;
      if (start < b && (end > a || (end === start && start >= a))) m.get(dayKey(d))!.push(e);
    }
  }
  for (const v of m.values()) v.sort(byStart);
  return m;
}

export const MonthView = memo(function MonthView({ days, month, events, onPickDay }: { days: Date[]; month: number; events: EventDto[]; calendars: CalendarDto[]; onPickDay: (d: Date) => void }) {
  const { width } = useWindowDimensions();
  const cell = Math.floor(Math.min(width, 900) / 7);
  const map = useMemo(() => perDay(days, events), [days, events]);
  return (
    <View>
      <View style={st.row}>{days.slice(0, 7).map((d) => <Text key={d.getDay()} style={[st.wd, { width: cell }]} maxFontSizeMultiplier={1.2}>{fmtWeekday(d, undefined, "narrow")}</Text>)}</View>
      {Array.from({ length: 6 }, (_, w) => (
        <View key={w} style={st.row}>
          {days.slice(w * 7, w * 7 + 7).map((d) => {
            const list = map.get(dayKey(d)) ?? [];
            const today = isSameDay(d, Date.now());
            return (
              <Press key={dayKey(d)} onPress={() => onPickDay(d)} accessibilityLabel={trn(list.length, "one:{day}, {n} event|other:{day}, {n} events", { day: fmtLongDay(d) })}
                style={[st.cell, { width: cell, height: Math.max(56, cell * 1.1) }]}>
                <View style={[st.num, today && { backgroundColor: colors.accent }]}>
                  <Text style={[st.numText, d.getMonth() !== month && { color: colors.textFaint }, today && { color: colors.accentText, fontWeight: weight.semibold }]} maxFontSizeMultiplier={1.2}>{fmtDayNum(d)}</Text>
                </View>
                {/* Up to three dots, then a count: titles do not fit a phone-width day cell at a readable size. */}
                <View style={st.dots}>
                  {list.slice(0, 3).map((e) => <View key={e.id} style={st.dot} />)}
                  {list.length > 3 ? <Text style={st.more} maxFontSizeMultiplier={1.2}>+{list.length - 3}</Text> : null}
                </View>
              </Press>
            );
          })}
        </View>
      ))}
    </View>
  );
});

export const AgendaView = memo(function AgendaView({ days, events, onOpen }: { days: Date[]; events: EventDto[]; calendars: CalendarDto[]; onOpen: (e: EventDto) => void }) {
  const sections = useMemo(() => {
    const m = perDay(days, events);
    return days.map((d) => ({ key: dayKey(d), day: d, data: m.get(dayKey(d)) ?? [] })).filter((x) => x.data.length);
  }, [days, events]);
  if (!sections.length) return <Empty icon="calendar-outline" title={tr("Nothing scheduled")} body={tr("Your next 30 days are clear.")} />;
  return (
    <SectionList sections={sections} keyExtractor={(e, i) => `${e.id}${i}`} stickySectionHeadersEnabled contentContainerStyle={{ paddingBottom: space(20) }} ItemSeparatorComponent={() => <View style={st.sep} />}
      renderSectionHeader={({ section }) => <Text style={st.sec} accessibilityRole="header">{isSameDay(section.day, Date.now()) ? `${tr("Today")} · ` : ""}{fmtLongDay(section.day)}</Text>}
      renderItem={({ item: e }) => {
        const { start, end } = eventSpan(e);
        return (
          <Press onPress={() => onOpen(e)} accessibilityLabel={`${e.title}, ${e.allDay ? tr("All day") : fmtTimeRange(start, end)}`} style={st.item}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={st.title} numberOfLines={2}>{e.title || "(no title)"}</Text>
              {e.location ? <Text style={st.sub} numberOfLines={1}>{e.location}</Text> : null}
            </View>
            <Text style={st.time} numberOfLines={1}>{e.allDay ? tr("All day") : fmtTimeRange(start, end)}</Text>
          </Press>
        );
      }} />
  );
});

const st = themed(() => StyleSheet.create({
  row: { flexDirection: "row" },
  wd: { textAlign: "center", fontSize: size.caption, color: colors.textDim, paddingVertical: 6, fontFamily: font.text },
  cell: { borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.border, paddingTop: 6, alignItems: "center" },
  num: { minWidth: 28, height: 28, borderRadius: 14, alignItems: "center", justifyContent: "center" },
  numText: { fontSize: size.ui, fontWeight: weight.medium, color: colors.text, fontFamily: font.text, fontVariant: ["tabular-nums"] },
  dots: { flexDirection: "row", alignItems: "center", gap: 3, marginTop: 4, minHeight: 16 },
  dot: { width: 5, height: 5, borderRadius: 3, backgroundColor: colors.accent },
  more: { fontSize: size.caption, lineHeight: 16, color: colors.textDim, fontFamily: font.text },
  sec: { backgroundColor: colors.bg, paddingHorizontal: space(4), paddingTop: space(6), paddingBottom: space(1), fontSize: size.label, fontWeight: weight.semibold, color: colors.textDim, fontFamily: font.text },
  item: { flexDirection: "row", gap: space(3), paddingHorizontal: space(4), paddingVertical: space(3), alignItems: "center", minHeight: 52 },
  sep: { height: StyleSheet.hairlineWidth, backgroundColor: colors.border, marginLeft: space(4) },
  title: { fontSize: size.read, lineHeight: 20, fontWeight: weight.medium, letterSpacing: -0.1, color: colors.text, fontFamily: font.text },
  sub: { fontSize: size.label, lineHeight: 18, color: colors.textDim, fontFamily: font.text, marginTop: 1 },
  time: { fontSize: size.caption, lineHeight: 16, color: colors.textDim, fontFamily: font.text, fontVariant: ["tabular-nums"] },
}));
