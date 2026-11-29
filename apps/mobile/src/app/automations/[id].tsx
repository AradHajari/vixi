// One automation (docs/TIME.md §7.3): /automations/new (optionally ?template=<key>) creates, /automations/<id> shows and
// edits. Trigger editor for the shapes people set by hand (once, every N, daily, weekdays, weekly, location); anything
// else the agent created (email, calendar, web, smart…) is shown as its sentence and kept as it is. Next 5 runs are
// computed locally at once, then replaced by the server's dry run (POST /v1/automations/:id/test) when it answers.
import type { AutomationDto, AutomationInput, AutomationRunDto, Trigger } from "@hermes/client";
import { defaultCatchUp, isLiveRun, isTimeTrigger, nextTriggerRuns } from "@hermes/client";
import * as Location from "expo-location";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Alert, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { fmtDateTime, fmtShortDay, fmtTime, relativeFromNow } from "@time-ui/components/calendar/dates";
import { ScreenHeader } from "@/components/ScreenHeader";
import { toast } from "@/components/Toast";
import { Button, Card, CHROME_MAX_SCALE, Empty, Field, Pill, Press, Row, SectionTitle, SkeletonRows, Stepper, Toggle, hitSlopFor, styles as ui, useScrolled } from "@/components/ui";
import { tr, trf, trn } from "@/i18n";
import { hermes } from "@/lib/hermes";
import { runTone } from "@/lib/time/core";
import { deleteAutomation, dispatch, errorText, loadAutomations, patchAutomation, useTime } from "@/lib/time/store";
import { templateFor } from "@/lib/time/templates";
import { colors, height, space, themed, type } from "@/theme";

type Mode = "once" | "every" | "daily" | "weekdays" | "weekly" | "location" | "other";
type Deliver = "app" | "telegram" | "whatsapp" | "email";
interface Model {
  mode: Mode; dayOffset: number; timeMin: number; everyN: number; everyUnit: "min" | "hour"; weekday: number;
  place: { name: string; lat: number; lng: number; radiusM: number } | null; on: "arrive" | "leave";
}
const TZ = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined; } catch { return undefined; } })();
const WEEKDAYS = [0, 1, 2, 3, 4, 5, 6];
const RADII = [100, 150, 300, 500];
const startOfToday = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; };
const roundUpMin = () => { const d = new Date(); return Math.min(23 * 60 + 45, Math.ceil((d.getHours() * 60 + d.getMinutes() + 30) / 15) * 15); };

/** The editor model for a trigger (mode "other" keeps the trigger untouched). */
function modelOf(t: Trigger | null): Model {
  const base: Model = { mode: "daily", dayOffset: 0, timeMin: 9 * 60, everyN: 1, everyUnit: "hour", weekday: 1, place: null, on: "arrive" };
  if (!t) return base;
  switch (t.type) {
    case "at": {
      const at = new Date(t.at);
      const day = new Date(at); day.setHours(0, 0, 0, 0);
      return { ...base, mode: "once", dayOffset: Math.max(0, Math.round((+day - +startOfToday()) / 86_400_000)), timeMin: at.getHours() * 60 + at.getMinutes() };
    }
    case "every": return t.minutes % 60 === 0 ? { ...base, mode: "every", everyN: t.minutes / 60, everyUnit: "hour" } : { ...base, mode: "every", everyN: t.minutes, everyUnit: "min" };
    case "cron": {
      const m = /^(\d+) (\d+) \* \* (\*|1-5|\d)$/.exec(t.cron.trim());
      if (!m) return { ...base, mode: "other" };
      const timeMin = Number(m[2]) * 60 + Number(m[1]);
      return m[3] === "*" ? { ...base, mode: "daily", timeMin } : m[3] === "1-5" ? { ...base, mode: "weekdays", timeMin } : { ...base, mode: "weekly", timeMin, weekday: Number(m[3]) % 7 };
    }
    case "location": return { ...base, mode: "location", place: { name: t.place.name, lat: t.place.lat, lng: t.place.lng, radiusM: t.place.radiusM ?? 150 }, on: t.on };
    default: return { ...base, mode: "other" };
  }
}
function triggerOf(m: Model, keep: Trigger | null): Trigger | null {
  const hh = Math.floor(m.timeMin / 60), mm = m.timeMin % 60;
  switch (m.mode) {
    case "once": { const d = startOfToday(); d.setDate(d.getDate() + m.dayOffset); d.setHours(hh, mm, 0, 0); return { type: "at", at: d.toISOString(), tz: TZ }; }
    case "every": return { type: "every", minutes: Math.max(1, m.everyN * (m.everyUnit === "hour" ? 60 : 1)), tz: TZ };
    case "daily": return { type: "cron", cron: `${mm} ${hh} * * *`, tz: TZ };
    case "weekdays": return { type: "cron", cron: `${mm} ${hh} * * 1-5`, tz: TZ };
    case "weekly": return { type: "cron", cron: `${mm} ${hh} * * ${m.weekday}`, tz: TZ };
    case "location": return m.place ? { type: "location", place: m.place, on: m.on, tz: TZ } : null;
    case "other": return keep;
  }
}
/** The missed-run policy matters for triggers with a planned time (time schedules and before/after meetings). */
const catchUpApplies = (t: Trigger | null) => !!t && (isTimeTrigger(t.type) || t.type === "calendar_relative");
const timeText = (min: number) => { const d = startOfToday(); d.setMinutes(min); return fmtTime(d); };
const weekdayName = (i: number) => { const d = new Date(2026, 10, 1 + i); return new Intl.DateTimeFormat(undefined, { weekday: "short" }).format(d); }; // 2026-11-01 is a Sunday

export default function AutomationScreen() {
  const { id, template } = useLocalSearchParams<{ id: string; template?: string }>();
  const isNew = !id || id === "new";
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const existing = useTime((s) => (!isNew ? s.automations[id!] : undefined));
  const [fetching, setFetching] = useState(!isNew && !existing);
  useEffect(() => {
    if (isNew || existing) return;
    void hermes.time.automation(id!).then((a) => dispatch({ t: "automation.upsert", automation: a }), () => undefined).finally(() => setFetching(false));
  }, [id]);
  if (!isNew && !existing) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg }}>
        <ScreenHeader title={tr("Automation")} />
        {fetching ? <View style={{ padding: space(4) }}><SkeletonRows n={4} /></View> : <Empty icon="flash-outline" title={tr("This automation is gone.")} />}
      </View>
    );
  }
  return <Editor key={existing?.id ?? `new-${template ?? ""}`} existing={existing ?? null} template={template} insetsBottom={insets.bottom} onDone={(nid) => (nid ? router.replace(`/automations/${encodeURIComponent(nid)}` as never) : router.back())} />;
}

function Editor({ existing, template, insetsBottom, onDone }: { existing: AutomationDto | null; template?: string; insetsBottom: number; onDone: (newId?: string) => void }) {
  const router = useRouter();
  const { scrolled, scrollProps } = useScrolled();
  const tpl = existing ? null : templateFor(template);
  type Seed = { name?: string; kind?: string; trigger: Trigger | null; action?: { text?: string; prompt?: string; deliver?: string }; showOnCalendar?: boolean; maxRuns?: number | null };
  const seed: Seed = (existing ?? tpl?.draft ?? { trigger: null }) as Seed;
  const [name, setName] = useState(seed.name ?? "");
  const [kind, setKind] = useState<"reminder" | "agent">(seed.kind === "reminder" ? "reminder" : "agent");
  const [text, setText] = useState(seed.action?.text ?? "");
  const [prompt, setPrompt] = useState(seed.action?.prompt ?? "");
  const [deliver, setDeliver] = useState<Deliver>((seed.action?.deliver as Deliver) ?? "app");
  const [showOnCalendar, setShowOnCalendar] = useState(seed.showOnCalendar ?? true);
  const [maxRuns, setMaxRuns] = useState<number | null>(seed.maxRuns ?? null);
  // undefined = the trigger's default (recurring catch up, one-time skip); only an explicit choice is sent.
  const [catchUp, setCatchUp] = useState<boolean | undefined>(existing && existing.catchUp !== defaultCatchUp(existing.trigger.type) ? existing.catchUp : undefined);
  const [m, setM] = useState<Model>(() => { const x = modelOf(seed.trigger); return seed.trigger ? x : { ...x, mode: "once", timeMin: roundUpMin() }; });
  const [busy, setBusy] = useState(false);
  const [locating, setLocating] = useState(false);
  const trigger = useMemo(() => triggerOf(m, seed.trigger), [m]);
  const isRunSpec = existing?.kind === "run_spec";

  // next runs: local first, the server's dry run when it answers
  const local = useMemo(() => (trigger ? nextTriggerRuns(trigger, new Date(), 5).map((d) => d.toISOString()) : []), [trigger]);
  const [server, setServer] = useState<{ key: string; runs: string[]; matches?: Array<{ at: string; text: string }> } | null>(null);
  const key = JSON.stringify(trigger);
  useEffect(() => {
    if (!trigger) return;
    const t = setTimeout(() => {
      void hermes.time.testAutomation(existing?.id ?? "draft", trigger).then((r) => { if (r.ok) setServer({ key, runs: r.nextRuns ?? [], matches: r.matches }); }, () => undefined);
    }, 500);
    return () => clearTimeout(t);
  }, [key]);
  const runs = server?.key === key && server.runs.length ? server.runs : local;

  const set = (p: Partial<Model>) => setM((x) => ({ ...x, ...p }));
  const pickHere = async () => {
    setLocating(true);
    try {
      let perm = await Location.getForegroundPermissionsAsync();
      if (!perm.granted && perm.canAskAgain) perm = await Location.requestForegroundPermissionsAsync();
      if (!perm.granted) { toast(tr("Location is off for Vixi AI"), "alert-circle"); return; }
      const fix = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
      let label = m.place?.name || tr("Here");
      try { const g = (await Location.reverseGeocodeAsync({ latitude: fix.coords.latitude, longitude: fix.coords.longitude }))[0]; if (g && !m.place?.name) label = g.name || g.street || label; } catch { /* keep label */ }
      set({ place: { name: label, lat: fix.coords.latitude, lng: fix.coords.longitude, radiusM: m.place?.radiusM ?? 150 } });
    } catch { toast(tr("Could not get your location"), "alert-circle"); } finally { setLocating(false); }
  };

  const valid = !!name.trim() && !!trigger && (isRunSpec || (kind === "reminder" ? !!text.trim() : !!prompt.trim()));
  const save = async () => {
    if (!valid || !trigger) return;
    setBusy(true);
    try {
      if (existing) {
        const action = isRunSpec ? { deliver } : kind === "reminder" ? { text: text.trim(), deliver } : { prompt: prompt.trim(), deliver };
        const saved = await patchAutomation(existing, { name: name.trim(), trigger, action, showOnCalendar, maxRuns, ...(catchUp !== undefined ? { catchUp } : {}) });
        if (saved) { toast(tr("Saved")); onDone(); }
      } else {
        const input: AutomationInput = {
          name: name.trim(), kind, trigger, showOnCalendar, maxRuns, icon: tpl?.icon ?? null, ...(catchUp !== undefined ? { catchUp } : {}),
          action: kind === "reminder" ? { text: text.trim(), deliver, silentOk: true } : { prompt: prompt.trim(), deliver, silentOk: true },
        };
        const a = await hermes.time.createAutomation(input);
        dispatch({ t: "automation.upsert", automation: a });
        toast(tr("Automation created"));
        onDone(a.id);
      }
    } catch (e) { toast(errorText(e), "alert-circle"); } finally { setBusy(false); }
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <ScreenHeader title={existing ? existing.name : tr("New automation")} scrolled={scrolled}
        right={<Button title={tr("Save")} size="sm" onPress={() => void save()} disabled={!valid} busy={busy} testID="automation-save" />} />
      <ScrollView {...scrollProps} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" contentContainerStyle={{ paddingHorizontal: space(4), paddingBottom: space(16) + insetsBottom }}>
        {existing ? <StatusBlock a={existing} /> : null}

        <SectionTitle>{tr("Name")}</SectionTitle>
        <Field value={name} onChangeText={setName} placeholder={tr("Morning brief")} autoCapitalize="sentences" testID="automation-name" maxLength={120} />

        {!isRunSpec ? (
          <>
            <SectionTitle>{tr("What happens")}</SectionTitle>
            <Chips value={kind} onChange={setKind} options={[{ value: "agent", label: tr("Vixi does a task") }, { value: "reminder", label: tr("Just remind me") }]} testID="automation-kind" />
            {kind === "reminder" ? (
              <Field value={text} onChangeText={setText} placeholder={tr("Reminder text")} autoCapitalize="sentences" autoCorrect testID="automation-text" maxLength={1000} />
            ) : (
              <Field value={prompt} onChangeText={setPrompt} multiline placeholder={tr("What should Vixi do each time?")} autoCapitalize="sentences" autoCorrect testID="automation-prompt" maxLength={20000} />
            )}
          </>
        ) : <Text style={[type.small, { marginTop: space(4), paddingHorizontal: 4 }]}>{tr("A team run Vixi starts with its saved goal and helpers.")}</Text>}

        <SectionTitle>{tr("When")}</SectionTitle>
        {m.mode === "other" ? (
          <Card><Row icon="flash-outline" title={existing?.triggerText ?? tr("Custom trigger")} subtitle={tr("Set by Vixi. Ask in chat to change it.")} /></Card>
        ) : (
          <>
            <Chips value={m.mode} onChange={(mode) => set({ mode })} testID="automation-mode" options={[
              { value: "once", label: tr("Once") }, { value: "daily", label: tr("Every day") }, { value: "weekdays", label: tr("Weekdays") },
              { value: "weekly", label: tr("Weekly") }, { value: "every", label: tr("Every…") }, { value: "location", label: tr("Place") },
            ]} />
            <Card style={{ gap: space(3) }}>
              {m.mode === "once" ? (
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: space(2) }}>
                  {[0, 1, 2, 3, 4, 5, 6].map((d) => {
                    const day = startOfToday(); day.setDate(day.getDate() + d);
                    return <Chip key={d} label={d === 0 ? tr("Today") : d === 1 ? tr("Tomorrow") : fmtShortDay(day)} on={m.dayOffset === d} onPress={() => set({ dayOffset: d })} />;
                  })}
                </ScrollView>
              ) : null}
              {m.mode === "weekly" ? (
                <View style={styles.wrap}>{WEEKDAYS.map((d) => <Chip key={d} label={weekdayName(d)} on={m.weekday === d} onPress={() => set({ weekday: d })} />)}</View>
              ) : null}
              {m.mode === "once" || m.mode === "daily" || m.mode === "weekdays" || m.mode === "weekly" ? (
                <View style={styles.between}><Text style={ui.rowTitle}>{tr("Time")}</Text>
                  <Stepper label={tr("Time")} valueText={timeText(m.timeMin)} testID="automation-time" onStep={(dir) => set({ timeMin: (m.timeMin + dir * 15 + 1440) % 1440 })} /></View>
              ) : null}
              {m.mode === "every" ? (
                <>
                  <View style={styles.between}><Text style={ui.rowTitle}>{tr("Every")}</Text>
                    <Stepper label={tr("Interval")} valueText={m.everyUnit === "hour" ? trf("{n} h", { n: m.everyN }) : trf("{n} min", { n: m.everyN })} onStep={(dir) => set({ everyN: Math.max(1, Math.min(m.everyUnit === "hour" ? 744 : 59, m.everyN + dir * (m.everyUnit === "min" ? 5 : 1))) })} /></View>
                  <Chips value={m.everyUnit} onChange={(everyUnit) => set({ everyUnit, everyN: everyUnit === "min" ? 30 : 1 })} options={[{ value: "min", label: tr("Minutes") }, { value: "hour", label: tr("Hours") }]} />
                </>
              ) : null}
              {m.mode === "location" ? (
                <>
                  <Chips value={m.on} onChange={(on) => set({ on })} options={[{ value: "arrive", label: tr("When I arrive") }, { value: "leave", label: tr("When I leave") }]} />
                  {m.place ? (
                    <Field value={m.place.name} onChangeText={(n) => set({ place: { ...m.place!, name: n } })} placeholder={tr("Place name")} autoCapitalize="words" maxLength={200} />
                  ) : null}
                  <Button title={m.place ? tr("Update to where I am") : tr("Use my current location")} kind="secondary" size="md" icon="locate-outline" busy={locating} onPress={() => void pickHere()} testID="automation-here" />
                  {m.place ? <View style={styles.wrap}>{RADII.map((r) => <Chip key={r} label={`${r} m`} on={m.place!.radiusM === r} onPress={() => set({ place: { ...m.place!, radiusM: r } })} />)}</View> : null}
                  <Text style={type.small}>{tr("Checked when Vixi AI is open on this phone (no background location yet).")}</Text>
                </>
              ) : null}
            </Card>
          </>
        )}
        {runs.length ? (
          <Text style={[type.small, { marginTop: space(2), paddingHorizontal: 4 }]} testID="automation-next-runs">{`${tr("Next")}: ${runs.slice(0, 5).map((r) => fmtDateTime(Date.parse(r))).join(" · ")}`}</Text>
        ) : server?.key === key && server.matches?.length ? (
          <Text style={[type.small, { marginTop: space(2), paddingHorizontal: 4 }]}>{`${tr("Would have matched")}: ${server.matches.slice(0, 3).map((x) => x.text).join(" · ")}`}</Text>
        ) : null}

        {catchUpApplies(trigger) ? (
          <>
            <SectionTitle>{tr("Missed runs")}</SectionTitle>
            <Chips value={(catchUp ?? defaultCatchUp(trigger!.type)) ? "on" : "off"} onChange={(v) => setCatchUp(v === "on")} testID="automation-catch-up" options={[
              { value: "on", label: tr("Run once when back") }, { value: "off", label: tr("Skip them") },
            ]} />
            <Text style={[type.small, { paddingHorizontal: 4 }]}>{tr("If Vixi couldn't run it at the planned time")}</Text>
          </>
        ) : null}

        <SectionTitle>{tr("Where results go")}</SectionTitle>
        <Chips value={deliver} onChange={setDeliver} testID="automation-deliver" options={[{ value: "app", label: tr("Vixi app") }, { value: "telegram", label: "Telegram" }, { value: "whatsapp", label: "WhatsApp" }, { value: "email", label: tr("Email") }]} />

        <SectionTitle>{tr("Options")}</SectionTitle>
        <Card>
          <Row icon="calendar-outline" title={tr("Show on calendar")} right={<Toggle value={showOnCalendar} onValueChange={setShowOnCalendar} label={tr("Show on calendar")} testID="automation-show-cal" />} />
          <Row icon="repeat-outline" title={tr("Stop after")} subtitle={maxRuns ? trn(maxRuns, "one:{n} run|other:{n} runs") : tr("Never")}
            right={<Stepper label={tr("Stop after")} valueText={maxRuns ? String(maxRuns) : "∞"} onStep={(dir) => setMaxRuns((v) => { const n = (v ?? 0) + dir; return n <= 0 ? null : n; })} />} />
        </Card>

        {existing ? <Actions a={existing} onGone={() => { void loadAutomations(); router.back(); }} /> : null}
        {existing ? <History a={existing} /> : null}
      </ScrollView>
    </View>
  );
}

function StatusBlock({ a }: { a: AutomationDto }) {
  const tone = runTone(a.lastStatus);
  return (
    <Card style={{ marginTop: space(4), gap: space(2) }}>
      <Text style={type.body}>{a.triggerText}</Text>
      <View style={[styles.wrap, { alignItems: "center" }]}>
        <Pill label={a.state === "active" ? tr("Active") : a.state === "paused" ? tr("Paused") : a.state === "done" ? tr("Finished") : tr("Error")} tone={a.state === "active" ? "ok" : a.state === "error" ? "bad" : "dim"} />
        {tone ? <Pill label={tr(tone.label)} tone={tone.tone} /> : null}
        {a.nextRunAt && a.state === "active" ? <Text style={type.small}>{trf("Next {when}", { when: relativeFromNow(Date.parse(a.nextRunAt)) })}</Text> : null}
      </View>
      {a.lastSummary ? <Text style={type.small} numberOfLines={4}>{a.lastSummary}</Text> : null}
      {a.error ? <Text style={[type.small, { color: colors.dangerText }]}>{a.error}</Text> : null}
    </Card>
  );
}

function Actions({ a, onGone }: { a: AutomationDto; onGone: () => void }) {
  const [running, setRunning] = useState(false);
  const runNow = async () => {
    setRunning(true);
    try { await hermes.time.runAutomation(a.id); toast(tr("Running now")); } catch (e) { toast(errorText(e), "alert-circle"); } finally { setRunning(false); }
  };
  const del = () => Alert.alert(tr("Delete this automation?"), a.runCount ? tr("Its run history goes too.") : undefined, [
    { text: tr("Cancel"), style: "cancel" },
    { text: tr("Delete"), style: "destructive", onPress: () => { void deleteAutomation(a).then(onGone); } },
  ]);
  return (
    <>
      <SectionTitle>{tr("Actions")}</SectionTitle>
      <Card>
        <Row icon="play-outline" title={tr("Run now")} onPress={running ? undefined : () => void runNow()} right={running ? <ActivityIndicator color={colors.textDim} /> : undefined} testID="automation-run" />
        {a.state === "active" || a.state === "paused" ? (
          <Row icon={a.state === "active" ? "pause-outline" : "play-forward-outline"} title={a.state === "active" ? tr("Pause") : tr("Resume")} onPress={() => void patchAutomation(a, { state: a.state === "active" ? "paused" : "active" })} testID="automation-pause" />
        ) : null}
      </Card>
      <View style={{ height: space(3) }} />
      <Card>
        <Row icon="trash-outline" danger title={tr("Delete")} onPress={del} testID="automation-delete" />
      </Card>
    </>
  );
}

function History({ a }: { a: AutomationDto }) {
  const router = useRouter();
  const [runs, setRuns] = useState<AutomationRunDto[] | null>(null);
  const [stopping, setStopping] = useState<string | null>(null);
  useEffect(() => { void hermes.time.automationRuns(a.id, 30).then(setRuns, () => setRuns([])); }, [a.id, a.lastRunAt, a.runCount, a.lastStatus]);
  const stop = async (r: AutomationRunDto) => {
    setStopping(r.id);
    try {
      const out = await hermes.time.cancelAutomationRun(a.id, r.id);
      setRuns((rs) => rs?.map((x) => (x.id === out.id ? out : x)) ?? rs);
      toast(out.status === "cancelled" ? tr("Run stopped") : tr("This run already finished"), out.status === "cancelled" ? "stop-circle-outline" : "information-circle-outline");
    } catch (e) { toast(errorText(e), "alert-circle"); } finally { setStopping(null); }
  };
  return (
    <>
      <SectionTitle>{tr("Runs")}</SectionTitle>
      {runs === null ? <SkeletonRows n={2} /> : !runs.length ? <Text style={[type.small, { paddingHorizontal: 4 }]}>{tr("No runs yet.")}</Text> : (
        <Card>
          {runs.map((r) => {
            const tone = runTone(r.status);
            const at = r.firedAt ?? r.scheduledFor;
            return (
              <Row key={r.id} title={at ? fmtDateTime(Date.parse(at)) : tr("Queued")} subtitle={r.summary ?? r.error ?? null}
                right={isLiveRun(r.status) ? (
                  <View style={[styles.wrap, { alignItems: "center" }]}>
                    {tone ? <Pill label={tr(tone.label)} tone={tone.tone} /> : null}
                    <Button size="sm" kind="secondary" icon="stop-circle-outline" title={tr("Stop")} hint={tr("Stop this run")} busy={stopping === r.id} onPress={() => void stop(r)} testID={`run-stop-${r.id}`} />
                  </View>
                ) : tone ? <Pill label={tr(tone.label)} tone={tone.tone} /> : undefined}
                onPress={r.sessionId ? () => router.push(`/session/${encodeURIComponent(r.sessionId!)}` as never) : undefined} testID={`run-${r.id}`} />
            );
          })}
        </Card>
      )}
    </>
  );
}

/** One choice of a radio group, drawn as the system's filter chip (outlined at rest, ink when picked). */
function Chip({ label, on, onPress }: { label: string; on: boolean; onPress: () => void }) {
  return (
    <Press onPress={onPress} role="radio" selected={on} checked={on} accessibilityLabel={label} hitSlop={hitSlopFor(height.chip)}
      style={[ui.filterChip, on && { backgroundColor: colors.fill, borderColor: colors.fill }]}>
      <Text style={[ui.chipText, { color: on ? colors.fillFg : colors.textDim }]} numberOfLines={1} maxFontSizeMultiplier={CHROME_MAX_SCALE}>{label}</Text>
    </Press>
  );
}
function Chips<T extends string>({ value, options, onChange, testID }: { value: T; options: Array<{ value: T; label: string }>; onChange: (v: T) => void; testID?: string }) {
  return (
    <View style={[styles.wrap, { marginBottom: space(3) }]} testID={testID} accessibilityRole="radiogroup">
      {options.map((o) => <Chip key={o.value} label={o.label} on={o.value === value} onPress={() => onChange(o.value)} />)}
    </View>
  );
}

const styles = themed(() => StyleSheet.create({
  wrap: { flexDirection: "row", flexWrap: "wrap", gap: space(2) },
  between: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space(3) },
}));
