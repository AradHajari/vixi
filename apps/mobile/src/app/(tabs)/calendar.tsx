// Calendar tab (docs/TIME.md §7.1–7.2): Today | Calendar switch. Calendar has Day / 3 days (phone default) / Week /
// Month / List, a quick-add bar ("Dinner with Sam Fri 7pm" → parsed draft), Ask Vixi, Automations, and the event sheet.
// Links: /calendar?event=<id> opens that event, /calendar?tab=today opens Today.
import type { AiOccurrenceDto, EventDto, RecurScope } from "@hermes/client";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Alert, StyleSheet, Text, View } from "react-native";
import type { Ghost } from "@time-ui/lib/time-store";
import { visibleEvents } from "@time-ui/lib/time-store";
import { type CalView, shiftAnchor, startOfDay, viewRange, viewTitle, zoneLabel } from "@time-ui/components/calendar/dates";
import { isRecurring } from "@time-ui/components/calendar/layout";
import { tr, trn } from "@/i18n";
import { toast } from "@/components/Toast";
import { Glyph } from "@/components/Glyph";
import { TabHeader } from "@/components/ScreenHeader";
import { CHROME_MAX_SCALE, Field, IconButton, Press, Segmented, styles as ui } from "@/components/ui";
import { EventSheet, type SheetTarget } from "@/components/time/EventSheet";
import { AgendaView, MonthView } from "@/components/time/MonthAgenda";
import { useScopeAsk } from "@/components/time/ScopeSheet";
import { TimeGrid } from "@/components/time/TimeGrid";
import { TodayList } from "@/components/time/TodayList";
import { haptics } from "@/lib/haptics";
import { hermes } from "@/lib/hermes";
import { addTodo, createEvent, dispatch, getTime, loadSoon, loadStatus, loadTodos, setView, updateEvent, useTime } from "@/lib/time/store";
import { localDay } from "@/lib/time/core";
import { colors, radius, size, space, themed, type } from "@/theme";

const VIEWS: Array<{ value: CalView; label: string }> = [
  { value: "day", label: "Day" }, { value: "3day", label: "3 days" }, { value: "week", label: "Week" }, { value: "month", label: "Month" }, { value: "agenda", label: "List" },
];

export default function CalendarScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ event?: string; tab?: string }>();
  const [mode, setMode] = useState<"today" | "calendar">(params.tab === "today" ? "today" : "calendar");
  const [view, setViewMode] = useState<CalView>("3day");
  const [anchor, setAnchor] = useState(() => startOfDay(Date.now()));
  const [target, setTarget] = useState<SheetTarget>(null);
  const [quick, setQuick] = useState("");
  const [parsing, setParsing] = useState(false);
  const scope = useScopeAsk();
  const settings = useTime((s) => s.settings);
  const calendars = useTime((s) => s.calendars);
  const accounts = useTime((s) => s.accounts);
  const statusLoaded = useTime((s) => s.statusLoaded);
  const occurrencesAll = useTime((s) => s.occurrences);
  const ghosts = useTime((s) => s.ghosts);
  const attention = useTime((s) => Object.values(s.automations).filter((a) => a.state === "error" || a.lastStatus === "needs_input" || a.lastStatus === "failed").length);

  const range = useMemo(() => viewRange(view, anchor, settings.weekStart), [view, anchor, settings.weekStart]);
  const events = useTime((s) => visibleEvents(s, +range.from, +range.to));
  const occurrences = useMemo(() => (settings.showAiLayer ? occurrencesAll.filter((o) => { const t = Date.parse(o.at); return t >= +range.from && t < +range.to; }) : []), [occurrencesAll, range, settings.showAiLayer]);

  useEffect(() => { void loadStatus(); void loadTodos(); }, []);
  useEffect(() => { setView(+range.from, +range.to); }, [range]);
  useEffect(() => { if (params.tab === "today") setMode("today"); else if (params.tab === "calendar") setMode("calendar"); }, [params.tab]);

  // /calendar?event=<id>: open it (from the cache, or after loading the next two days).
  useEffect(() => {
    const id = params.event;
    if (!id) return;
    const open = () => { const e = getTime().events[id]; if (e) { setMode("calendar"); setAnchor(startOfDay(Date.parse(e.start))); setTarget({ kind: "event", event: e }); return true; } return false; };
    if (!open()) void loadSoon().then(() => { if (!open()) toast(tr("That event is no longer on your calendar"), "alert-circle"); });
    router.setParams({ event: "" });
  }, [params.event]); // eslint-disable-line react-hooks/exhaustive-deps

  const openEvent = useCallback((e: EventDto) => setTarget({ kind: "event", event: e }), []);
  const openEventId = useCallback((id: string) => { const e = getTime().events[id]; if (e) { setMode("calendar"); setTarget({ kind: "event", event: e }); } }, []);
  const onCreate = useCallback((start: number, end: number) => { haptics.tap(); setTarget({ kind: "new", start, end }); }, []);
  const onMove = useCallback(async (e: EventDto, start: number, end: number) => {
    let sc: RecurScope = "this";
    if (isRecurring(e)) { const s = await scope.ask("edit"); if (!s) return; sc = s; }
    haptics.success();
    await updateEvent(e, { start: new Date(start).toISOString(), end: new Date(end).toISOString() }, sc);
  }, [scope]);
  const onOcc = useCallback((o: AiOccurrenceDto) => router.push(`/automations/${encodeURIComponent(o.automationId)}` as never), [router]);
  const onGhost = useCallback((g: Ghost) => {
    Alert.alert(g.title, g.reason ?? undefined, [
      { text: tr("Discard"), style: "destructive", onPress: () => dispatch({ t: "ghost.remove", id: g.id }) },
      { text: tr("Adjust"), onPress: () => { dispatch({ t: "ghost.remove", id: g.id }); setTarget({ kind: "new", start: Date.parse(g.start), end: Date.parse(g.end), title: g.title, draft: g.todoId ? { todoId: g.todoId } : undefined }); } },
      { text: tr("Accept"), onPress: () => { dispatch({ t: "ghost.remove", id: g.id }); void createEvent({ title: g.title, start: g.start, end: g.end, ...(g.todoId ? { todoId: g.todoId } : {}) }); } },
    ]);
  }, []);
  const pickDay = useCallback((d: Date) => { setAnchor(startOfDay(d)); setViewMode("day"); }, []);

  const submitQuick = async () => {
    const text = quick.trim();
    if (!text) return;
    setParsing(true);
    try {
      let tz: string | undefined;
      try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { /* server default */ }
      const r = await hermes.time.parse(text, tz, new Date().toISOString());
      setQuick("");
      if (r.kind === "todo" && r.todo) { await addTodo({ ...r.todo, plannedFor: r.todo.plannedFor ?? (r.todo.dueDate ? undefined : localDay()) }); toast(tr("Added to Today")); return; }
      const ev = r.event;
      const start = ev?.start ? Date.parse(ev.start) : +anchor + 9 * 3600_000;
      const end = ev?.end ? Date.parse(ev.end) : start + (ev?.durationMin ?? settings.defaultDurationMin) * 60_000;
      setTarget({ kind: "new", start, end, title: ev?.title ?? text, draft: ev });
    } catch {
      // No parser (older control) or offline: open a draft with the text as the title.
      setTarget({ kind: "new", start: +anchor + 9 * 3600_000, end: +anchor + 9 * 3600_000 + settings.defaultDurationMin * 60_000, title: text });
      setQuick("");
    } finally { setParsing(false); }
  };

  const zone = useMemo(() => zoneLabel().short, []);
  const onlyVixi = statusLoaded && !accounts.some((a) => a.provider !== "vixi");
  const title = mode === "today" ? tr("Today") : viewTitle(view, range.days, undefined, true);

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <TabHeader title={title} largeTitle={false} right={(
        <>
          <View>
            <IconButton icon="flash-outline" color={colors.text} label={attention ? trn(attention, "one:Automations, {n} needs you|other:Automations, {n} need you") : tr("Automations")} onPress={() => router.push("/automations" as never)} testID="cal-automations" />
            {attention ? <View style={st.badge} pointerEvents="none" /> : null}
          </View>
          <IconButton icon="sparkles-outline" color={colors.text} label={tr("Ask Vixi about your calendar")} onPress={() => router.push(`/?ask=${encodeURIComponent("About my calendar: ")}` as never)} testID="cal-ask" />
          <IconButton icon="add" color={colors.text} label={tr("New event")} onPress={() => { const s = Math.max(+anchor + 9 * 3600_000, Math.ceil(Date.now() / 1_800_000) * 1_800_000); setTarget({ kind: "new", start: s, end: s + settings.defaultDurationMin * 60_000 }); }} testID="cal-new" />
        </>
      )} />
      <View style={{ paddingHorizontal: space(4), paddingTop: space(2) }}>
        <Segmented value={mode} onChange={setMode} label={tr("Show")} testID="cal-mode" options={[{ value: "today", label: tr("Today") }, { value: "calendar", label: tr("Calendar") }]} />
      </View>
      {mode === "today" ? <TodayList onOpenEvent={openEventId} /> : (
        <>
          <View style={st.quick}>
            <Field value={quick} onChangeText={setQuick} onSubmitEditing={() => void submitQuick()} returnKeyType="done" placeholder={tr("Dinner with Sam Fri 7pm")}
              autoCapitalize="sentences" accessibilityLabel={tr("Quick add an event or todo")} testID="cal-quick" maxLength={500} style={parsing ? { paddingRight: 44 } : undefined} />
            {parsing ? <ActivityIndicator size="small" color={colors.textDim} style={st.parsing} /> : null}
          </View>
          <View style={{ paddingHorizontal: space(4) }}>
            <Segmented value={view} onChange={setViewMode} label={tr("View")} testID="cal-view" options={VIEWS.map((v) => ({ value: v.value, label: tr(v.label) }))} />
          </View>
          <View style={st.nav}>
            <IconButton icon="chevron-back" label={tr("Previous")} onPress={() => setAnchor((a) => shiftAnchor(view, a, -1))} size={32} testID="cal-prev" />
            <Press onPress={() => setAnchor(startOfDay(Date.now()))} accessibilityLabel={tr("Go to today")} hitSlop={6} style={[ui.btnSm, st.todayBtn]}><Text style={[ui.btnText, st.todayText]} maxFontSizeMultiplier={CHROME_MAX_SCALE}>{tr("Today")}</Text></Press>
            <IconButton icon="chevron-forward" label={tr("Next")} onPress={() => setAnchor((a) => shiftAnchor(view, a, 1))} size={32} testID="cal-next" />
            <View style={{ flex: 1 }} />
            <Text style={type.caption} numberOfLines={1}>{zone}</Text>
          </View>
          {onlyVixi ? (
            <Press onPress={() => router.push("/connections" as never)} accessibilityLabel={tr("Connect Google or Outlook to see your other calendars")} style={st.connect}>
              <Glyph name="link" size={16} color={colors.textDim} />
              <Text style={[type.small, { flex: 1, color: colors.text }]}>{tr("Connect Google or Outlook to see your other calendars")}</Text>
              <Glyph name="chevron" size={14} color={colors.placeholder} stroke={2} />
            </Press>
          ) : null}
          <View style={{ flex: 1 }}>
            {view === "month" ? <MonthView days={range.days} month={anchor.getMonth()} events={events} calendars={calendars} onPickDay={pickDay} />
              : view === "agenda" ? <AgendaView days={range.days} events={events} calendars={calendars} onOpen={openEvent} />
              : <TimeGrid key={view} days={range.days} events={events} calendars={calendars} occurrences={occurrences} ghosts={ghosts}
                  workStart={settings.workStart} workEnd={settings.workEnd} workDays={settings.workDays}
                  onOpen={openEvent} onOpenOccurrence={onOcc} onOpenGhost={onGhost} onCreate={onCreate} onMove={onMove}
                  onSelectDay={view === "day" ? undefined : pickDay} />}
          </View>
        </>
      )}
      <EventSheet target={target} onClose={() => setTarget(null)} />
      {scope.node}
    </View>
  );
}

const st = themed(() => StyleSheet.create({
  badge: { position: "absolute", top: 6, right: 6, width: 8, height: 8, borderRadius: 4, backgroundColor: colors.accent, borderWidth: 1.5, borderColor: colors.bg },
  quick: { marginHorizontal: space(4), marginTop: space(3) },
  parsing: { position: "absolute", right: 14, top: 12 },
  nav: { flexDirection: "row", alignItems: "center", gap: space(1), paddingHorizontal: space(3), paddingVertical: space(2) },
  todayBtn: { alignItems: "center", justifyContent: "center", backgroundColor: colors.hover },
  todayText: { fontSize: size.label, color: colors.text },
  connect: { flexDirection: "row", alignItems: "center", gap: space(2), marginHorizontal: space(4), marginBottom: space(2), paddingHorizontal: space(3), minHeight: 44, borderRadius: radius.field, backgroundColor: colors.hover },
}));
