// Automations list (docs/TIME.md §7.3): templates, Scheduled | When something happens, Active / Paused / Finished,
// one card per automation with its sentence, next run, last run status, a pause toggle and "show on calendar".
import type { AutomationDto } from "@hermes/client";
import { Ionicons } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import { useEffect, useMemo, useState } from "react";
import { RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { relativeFromNow } from "@time-ui/components/calendar/dates";
import { ScreenHeader } from "@/components/ScreenHeader";
import { Button, Empty, FilterChip, FilterRow, IconButton, IconTile, PageTitle, Pill, Press, Segmented, SkeletonRows, Stagger, Toggle, speak, useScrolled, type IconName } from "@/components/ui";
import { tr, trf } from "@/i18n";
import { isScheduled, needsAttention, runTone } from "@/lib/time/core";
import { loadAutomations, patchAutomation, useTime } from "@/lib/time/store";
import { templates } from "@/lib/time/templates";
import { borderW, colors, font, radius, size, space, themed, type, weight } from "@/theme";

type Tab = "scheduled" | "events";
type Filter = "active" | "paused" | "done";

export default function AutomationsScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { scrolled, scrollProps } = useScrolled();
  const all = useTime((s) => Object.values(s.automations));
  const loaded = useTime((s) => s.automationsLoaded);
  const [tab, setTab] = useState<Tab>("scheduled");
  const [filter, setFilter] = useState<Filter>("active");
  const [refreshing, setRefreshing] = useState(false);
  useEffect(() => { void loadAutomations(); }, []);

  const shown = useMemo(() => all
    .filter((a) => (tab === "scheduled" ? isScheduled(a) : !isScheduled(a)))
    .filter((a) => (filter === "active" ? a.state === "active" || a.state === "error" : filter === "paused" ? a.state === "paused" : a.state === "done"))
    .sort((a, b) => Number(needsAttention(b)) - Number(needsAttention(a)) || (a.nextRunAt ?? "9").localeCompare(b.nextRunAt ?? "9") || a.name.localeCompare(b.name)), [all, tab, filter]);

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <ScreenHeader largeTitle title={tr("Automations")} scrolled={scrolled} right={<IconButton icon="add" color={colors.text} label={tr("New automation")} onPress={() => router.push("/automations/new" as never)} testID="automations-new" />} />
      <ScrollView {...scrollProps} contentContainerStyle={{ paddingHorizontal: space(4), paddingBottom: space(16) + insets.bottom }}
        refreshControl={<RefreshControl tintColor={colors.textDim} refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await loadAutomations(); setRefreshing(false); }} />}>
        <PageTitle title={tr("Automations")} lead={tr("Tasks Vixi runs for you, on a schedule or when something happens.")} />
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginHorizontal: -space(4), marginTop: space(4) }} contentContainerStyle={{ gap: space(2), paddingHorizontal: space(4) }} testID="automation-templates">
          {templates().filter((t) => t.key !== "reminder").map((t) => (
            <Press key={t.key} onPress={() => router.push(`/automations/new?template=${t.key}` as never)} testID={`template-${t.key}`} accessibilityLabel={tr(t.name)} style={styles.template}>
              <IconTile icon={t.icon as IconName} size={24} />
              <Text style={styles.templateText} numberOfLines={2}>{tr(t.name)}</Text>
            </Press>
          ))}
        </ScrollView>
        <View style={{ marginTop: space(6) }}>
          <Segmented<Tab> value={tab} onChange={setTab} testID="automations-tab" label={tr("Show")}
            options={[{ value: "scheduled", label: tr("Scheduled") }, { value: "events", label: tr("When something happens") }]} />
        </View>
        <FilterRow style={{ marginHorizontal: -space(4), marginTop: space(3), marginBottom: space(1) }}>
          {(["active", "paused", "done"] as Filter[]).map((f) => (
            <FilterChip key={f} onPress={() => setFilter(f)} selected={filter === f} testID={`automations-filter-${f}`}
              label={f === "active" ? tr("Active") : f === "paused" ? tr("Paused") : tr("Finished")} />
          ))}
        </FilterRow>
        {!loaded && !shown.length ? <View style={{ marginTop: space(3) }}><SkeletonRows n={3} /></View> : null}
        {shown.map((a, i) => <Stagger key={a.id} i={i}><AutomationRow a={a} onOpen={() => router.push(`/automations/${encodeURIComponent(a.id)}` as never)} /></Stagger>)}
        {loaded && !shown.length ? (
          <Empty icon="flash-outline" title={filter === "active" ? tr("No automations yet") : tr("Nothing here")}
            body={tr("Ask Vixi in chat (\"every weekday at 8, summarise my inbox\") or start from a template.")}
            action={<Button title={tr("New automation")} icon="add" onPress={() => router.push("/automations/new" as never)} />} />
        ) : null}
      </ScrollView>
    </View>
  );
}

function AutomationRow({ a, onOpen }: { a: AutomationDto; onOpen: () => void }) {
  const tone = runTone(a.lastStatus);
  const next = a.nextRunAt && a.state === "active" ? relativeFromNow(Date.parse(a.nextRunAt)) : null;
  const icon = (a.icon && a.icon in Ionicons.glyphMap ? a.icon : a.kind === "reminder" ? "alarm-outline" : "sparkles-outline") as IconName;
  return (
    <Press onPress={onOpen} testID={`automation-${a.id}`} accessibilityLabel={speak(a.name, a.triggerText, next ? trf("Next {when}", { when: next }) : null, tone ? tr(tone.label) : null)} style={styles.card}>
      <View style={styles.cardTop}>
        <IconTile icon={icon} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={styles.name} numberOfLines={1}>{a.name}</Text>
          <Text style={type.small} numberOfLines={2}>{a.triggerText}{a.action.prompt ? ` · ${a.action.prompt}` : a.action.text ? ` · ${a.action.text}` : ""}</Text>
        </View>
        {a.state === "active" || a.state === "paused" ? (
          <Toggle value={a.state === "active"} label={tr("Active")} testID={`automation-toggle-${a.id}`} onValueChange={(v) => void patchAutomation(a, { state: v ? "active" : "paused" })} />
        ) : null}
      </View>
      <View style={styles.cardBottom}>
        {next ? <Text style={styles.next}>{trf("Next {when}", { when: next })}</Text> : <View style={{ flex: 1 }} />}
        {a.state === "error" ? <Pill label={tr("Error")} tone="bad" /> : tone ? <Pill label={tr(tone.label)} tone={tone.tone} /> : null}
        <IconButton icon={a.showOnCalendar ? "eye-outline" : "eye-off-outline"} size={32} color={a.showOnCalendar ? colors.textDim : colors.placeholder}
          label={a.showOnCalendar ? tr("Hide from calendar") : tr("Show on calendar")} onPress={() => void patchAutomation(a, { showOnCalendar: !a.showOnCalendar })} testID={`automation-eye-${a.id}`} />
      </View>
    </Press>
  );
}

const styles = themed(() => StyleSheet.create({
  template: { width: 132, minHeight: 76, padding: space(3), gap: space(2), borderRadius: radius.field, backgroundColor: colors.surface, borderWidth: borderW, borderColor: colors.border },
  templateText: { fontSize: size.label, lineHeight: 18, fontWeight: weight.medium, color: colors.text, fontFamily: font.text },
  card: { marginTop: space(3), padding: space(4), borderRadius: radius.lg, backgroundColor: colors.surface, borderWidth: borderW, borderColor: colors.border, gap: space(3) },
  cardTop: { flexDirection: "row", alignItems: "center", gap: space(3) },
  name: { fontSize: size.read, lineHeight: 20, fontWeight: weight.medium, letterSpacing: -0.1, color: colors.text, fontFamily: font.text },
  cardBottom: { flexDirection: "row", alignItems: "center", gap: space(2), minHeight: 32 },
  next: { flex: 1, fontSize: size.caption, lineHeight: 16, color: colors.textDim, fontFamily: font.text },
}));
