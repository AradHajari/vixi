// Calendar settings (docs/TIME.md §7.5): which calendars show (grouped by account), the default calendar for new events,
// week start, working hours, default event length, declined events, the Vixi AI tasks layer, event reminders (push and
// this phone's local reminders), mirroring AI tasks to Google, todo rollover and the morning brief.
import type { CalendarDto } from "@hermes/client";
import { useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ScreenHeader } from "@/components/ScreenHeader";
import { toast } from "@/components/Toast";
import { Card, PageTitle, Press, Row, SectionTitle, Segmented, Stepper, Toggle, styles as ui, useScrolled } from "@/components/ui";
import { tr, trf } from "@/i18n";
import { hermes } from "@/lib/hermes";
import { dispatch, errorText, getTime, loadStatus, setCalendarSettings, useTime } from "@/lib/time/store";
import { colors, font, size, space, themed, type, weight } from "@/theme";

const hm = (s: string | null | undefined, d: number) => { const m = /^(\d{1,2}):(\d{2})$/.exec(s ?? ""); return m ? Number(m[1]) * 60 + Number(m[2]) : d; };
const toHm = (min: number) => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
const show = (min: number) => { const d = new Date(); d.setHours(0, min, 0, 0); return new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(d); };

async function patchCalendar(c: CalendarDto, patch: { visible?: boolean; isDefault?: true }) {
  dispatch({ t: "calendar", calendar: { ...c, ...patch } });
  try { dispatch({ t: "calendar", calendar: await hermes.time.updateCalendar(c.id, patch) }); }
  catch (e) { dispatch({ t: "calendar", calendar: c }); toast(errorText(e), "alert-circle"); }
}

export default function CalendarSettingsScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { scrolled, scrollProps } = useScrolled();
  const settings = useTime((s) => s.settings);
  const accounts = useTime((s) => s.accounts);
  const calendars = useTime((s) => s.calendars);
  const [refreshing, setRefreshing] = useState(false);
  useEffect(() => { void loadStatus(); }, []);
  const set = (p: Partial<typeof settings>) => void setCalendarSettings(p);
  const workStart = hm(settings.workStart, 540), workEnd = hm(settings.workEnd, 1020);
  const groups = accounts.length ? accounts.map((a) => ({ key: a.id, label: a.label, status: a.status, list: calendars.filter((c) => c.accountId === a.id) })) : [{ key: "all", label: tr("Calendars"), status: "ok" as const, list: calendars }];
  const orphans = accounts.length ? calendars.filter((c) => !accounts.some((a) => a.id === c.accountId)) : [];
  if (orphans.length) groups.push({ key: "other", label: tr("Other"), status: "ok", list: orphans });
  const hasGoogle = accounts.some((a) => a.provider === "google");

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <ScreenHeader largeTitle title={tr("Calendar")} scrolled={scrolled} />
      <ScrollView {...scrollProps} contentContainerStyle={{ paddingHorizontal: space(4), paddingBottom: space(16) + insets.bottom }}
        refreshControl={<RefreshControl tintColor={colors.textDim} refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await loadStatus(); setRefreshing(false); }} />}>
        <PageTitle title={tr("Calendar")} lead={tr("Which calendars show, your week and hours, and reminders.")} />
        {groups.map((g) => (
          <View key={g.key}>
            <SectionTitle>{g.label}</SectionTitle>
            {g.status !== "ok" && g.status !== "syncing" ? <Text style={[type.small, { color: colors.warnText, marginBottom: space(2), paddingHorizontal: 4 }]}>{g.status === "needs_write" ? tr("Read-only: allow editing in Connections") : tr("Needs reconnecting in Connections")}</Text> : null}
            <Card>
              {g.list.map((c) => (
                <Row key={c.id} title={c.name} subtitle={c.isDefault ? tr("Default for new events") : c.access === "reader" || c.access === "freebusy" ? tr("Read-only") : null}
                  right={
                    <View style={styles.right}>
                      {!c.isDefault && (c.access === "owner" || c.access === "writer") ? (
                        <Press onPress={() => void patchCalendar(c, { isDefault: true })} hitSlop={12} accessibilityLabel={`${tr("Make default")}: ${c.name}`} testID={`cal-default-${c.id}`}>
                          <Text style={styles.link}>{tr("Make default")}</Text>
                        </Press>
                      ) : null}
                      <View style={[styles.dot, { backgroundColor: c.color || colors.accent }]} accessibilityElementsHidden importantForAccessibility="no" />
                      <Toggle value={c.visible} label={c.name} onValueChange={(v) => void patchCalendar(c, { visible: v })} testID={`cal-visible-${c.id}`} />
                    </View>
                  } />
              ))}
              {!g.list.length ? <Row title={tr("No calendars yet")} /> : null}
            </Card>
          </View>
        ))}
        <View style={{ height: space(3) }} />
        <Card>
          <Row icon="add-circle-outline" title={tr("Connect Google, Outlook or iCloud")} onPress={() => router.push("/connections" as never)} testID="cal-connect" />
        </Card>

        <SectionTitle>{tr("Week and hours")}</SectionTitle>
        <Text style={[type.small, { marginBottom: space(2), paddingHorizontal: 4 }]}>{tr("Week starts on")}</Text>
        <Segmented<"0" | "1" | "6"> value={String(settings.weekStart) as "0" | "1" | "6"} onChange={(v) => set({ weekStart: Number(v) as 0 | 1 | 6 })} testID="cal-week-start"
          options={[{ value: "0", label: tr("Sunday") }, { value: "1", label: tr("Monday") }, { value: "6", label: tr("Saturday") }]} />
        <View style={{ height: space(3) }} />
        <Card style={{ gap: space(3) }}>
          <View style={styles.between}><Text style={ui.rowTitle}>{tr("Work starts")}</Text>
            <Stepper label={tr("Work starts")} valueText={show(workStart)} onStep={(d) => { const n = Math.max(0, Math.min(workEnd - 30, workStart + d * 30)); set({ workStart: toHm(n) }); }} /></View>
          <View style={styles.between}><Text style={ui.rowTitle}>{tr("Work ends")}</Text>
            <Stepper label={tr("Work ends")} valueText={show(workEnd)} onStep={(d) => { const n = Math.min(1410, Math.max(workStart + 30, workEnd + d * 30)); set({ workEnd: toHm(n) }); }} /></View>
          <View style={styles.between}><Text style={[ui.rowTitle, { flexShrink: 1 }]}>{tr("New event length")}</Text>
            <Stepper label={tr("New event length")} valueText={trf("{n} min", { n: settings.defaultDurationMin })} onStep={(d) => set({ defaultDurationMin: Math.max(5, Math.min(480, settings.defaultDurationMin + d * (settings.defaultDurationMin >= 60 ? 30 : 15))) })} /></View>
        </Card>

        <SectionTitle>{tr("Show")}</SectionTitle>
        <Card>
          <Row icon="close-circle-outline" title={tr("Declined events")} right={<Toggle value={settings.showDeclined} label={tr("Declined events")} onValueChange={(v) => set({ showDeclined: v })} />} />
          <Row icon="sparkles-outline" title={tr("Vixi AI tasks")} subtitle={tr("Automations on the calendar")} right={<Toggle value={settings.showAiLayer} label={tr("Vixi AI tasks")} onValueChange={(v) => set({ showAiLayer: v })} testID="cal-ai-layer" />} />
          {hasGoogle ? <Row icon="logo-google" title={tr("Also show Vixi's tasks in Google Calendar")} right={<Toggle value={settings.mirrorAiToProvider} label={tr("Mirror to Google")} onValueChange={(v) => set({ mirrorAiToProvider: v })} />} /> : null}
        </Card>

        <SectionTitle>{tr("Reminders")}</SectionTitle>
        <Card>
          <Row icon="notifications-outline" title={tr("Event reminders")} subtitle={tr("Also scheduled on this phone for the next 48 hours, so they work offline")}
            right={<Toggle value={settings.eventReminderPush} label={tr("Event reminders")} onValueChange={(v) => set({ eventReminderPush: v })} testID="cal-reminders" />} />
          <Row icon="sunny-outline" title={tr("Morning brief")} subtitle={settings.morningBriefAt ? show(hm(settings.morningBriefAt, 480)) : tr("Off")}
            right={
              <View style={styles.right}>
                {settings.morningBriefAt ? <Stepper label={tr("Morning brief")} valueText={show(hm(settings.morningBriefAt, 480))} onStep={(d) => set({ morningBriefAt: toHm((hm(settings.morningBriefAt, 480) + d * 15 + 1440) % 1440) })} /> : null}
                <Toggle value={!!settings.morningBriefAt} label={tr("Morning brief")} onValueChange={(v) => set({ morningBriefAt: v ? "08:00" : null })} />
              </View>
            } />
        </Card>

        <SectionTitle>{tr("Todos")}</SectionTitle>
        <Text style={[type.small, { marginBottom: space(2), paddingHorizontal: 4 }]}>{tr("Unfinished todos move to today")}</Text>
        <Segmented<"auto" | "ask" | "never"> value={settings.todoRollover} onChange={(v) => set({ todoRollover: v })} testID="cal-rollover"
          options={[{ value: "auto", label: tr("Automatically") }, { value: "ask", label: tr("Ask me") }, { value: "never", label: tr("Never") }]} />
        <Text style={[type.caption, { marginTop: space(6), textAlign: "center" }]}>{getTime().statusLoaded ? "" : tr("Loading…")}</Text>
      </ScrollView>
    </View>
  );
}

const styles = themed(() => StyleSheet.create({
  right: { flexDirection: "row", alignItems: "center", gap: space(2) },
  dot: { width: 8, height: 8, borderRadius: 4 },
  link: { fontSize: size.label, fontWeight: weight.medium, color: colors.accentStrong, fontFamily: font.text },
  between: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space(3) },
}));
