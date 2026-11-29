// The event bottom sheet (docs/TIME.md §7.1): view an event (time, calendar, place, Join, guests + RSVP, notes, Open in
// Google/Outlook, Ask Vixi) and edit or create one (title, day/time steppers, length, calendar, repeat, reminder,
// place, notes). Recurring edits and deletes ask this / following / all.
import type { CalendarDto, EventDto, EventInput, RecurScope } from "@hermes/client";
import { useRouter } from "expo-router";
import { useEffect, useMemo, useState } from "react";
import { Alert, Linking, ScrollView, StyleSheet, Text, View } from "react-native";
import { MIN, addDays, fmtLongDay, fmtTime, fmtTimeRange } from "@time-ui/components/calendar/dates";
import { eventSpan, isRecurring } from "@time-ui/components/calendar/layout";
import { tr, trf, trn } from "@/i18n";
import { Button, CHROME_MAX_SCALE, Dot, Field, Pill, Press, Segmented, Sheet, SheetOption, Stepper, hitSlopFor, styles as ui } from "@/components/ui";
import { canJoin } from "@/lib/time/core";
import { createEvent, deleteEvent, rsvp, updateEvent, useTime } from "@/lib/time/store";
import { colors, height, space, themed, type, weight } from "@/theme";
import { useScopeAsk } from "./ScopeSheet";

export type SheetTarget = { kind: "event"; event: EventDto } | { kind: "new"; start: number; end: number; title?: string; draft?: Partial<EventInput> } | null;

const LENGTHS = [15, 30, 45, 60, 90, 120];
const REPEATS: Array<{ key: string; label: string; rule: string | null }> = [
  { key: "none", label: "Never", rule: null },
  { key: "daily", label: "Daily", rule: "RRULE:FREQ=DAILY" },
  { key: "weekdays", label: "Weekdays", rule: "RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR" },
  { key: "weekly", label: "Weekly", rule: "RRULE:FREQ=WEEKLY" },
  { key: "monthly", label: "Monthly", rule: "RRULE:FREQ=MONTHLY" },
];
const REMINDERS: Array<{ v: number[] | null; label: string }> = [{ v: [], label: "None" }, { v: [5], label: "5 min" }, { v: null, label: "10 min" }, { v: [30], label: "30 min" }, { v: [60], label: "1 h" }];
const repeatKey = (r: string[] | null | undefined) => REPEATS.find((x) => x.rule && r?.[0]?.startsWith(x.rule) && r[0] === x.rule)?.key ?? (r?.length ? "custom" : "none");
const providerName = (p: string) => (p === "google" ? "Google Calendar" : p === "microsoft" ? "Outlook" : p === "caldav" ? "iCloud" : null);

interface Draft { title: string; start: number; durMin: number; allDay: boolean; calendarId: string | null; repeat: string; reminders: number[] | null; location: string; notes: string }

function draftOf(t: Exclude<SheetTarget, null>, cals: CalendarDto[]): Draft {
  if (t.kind === "event") {
    const { start, end } = eventSpan(t.event);
    return { title: t.event.title, start, durMin: Math.max(15, Math.round((end - start) / MIN)), allDay: t.event.allDay, calendarId: t.event.calendarId, repeat: repeatKey(t.event.recurrence),
      reminders: t.event.reminders, location: t.event.location ?? "", notes: t.event.notes ?? "" };
  }
  const def = cals.find((c) => c.isDefault) ?? cals.find((c) => c.access === "owner" || c.access === "writer");
  return { title: t.title ?? t.draft?.title ?? "", start: t.start, durMin: Math.max(15, Math.round((t.end - t.start) / MIN)), allDay: !!t.draft?.allDay, calendarId: t.draft?.calendarId ?? def?.id ?? null,
    repeat: repeatKey(t.draft?.recurrence), reminders: t.draft?.reminders ?? null, location: t.draft?.location ?? "", notes: t.draft?.notes ?? "" };
}

export function EventSheet({ target, onClose }: { target: SheetTarget; onClose: () => void }) {
  const router = useRouter();
  const calendars = useTime((s) => s.calendars);
  // Follow the live copy (realtime / confirm) of the event being viewed.
  const liveEv = useTime((s) => (target?.kind === "event" ? s.events[target.event.id] ?? null : null));
  const ev = target?.kind === "event" ? liveEv ?? target.event : null;
  const [editing, setEditing] = useState(false);
  const [d, setD] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const scope = useScopeAsk();
  useEffect(() => { if (target) { setD(draftOf(target, calendars)); setEditing(target.kind === "new"); } }, [target]); // eslint-disable-line react-hooks/exhaustive-deps
  const writable = useMemo(() => calendars.filter((c) => c.access === "owner" || c.access === "writer"), [calendars]);
  if (!target || !d) return <Sheet open={false} onClose={onClose}>{null}</Sheet>;
  const cal = calendars.find((c) => c.id === (ev?.calendarId ?? d.calendarId));
  const set = (p: Partial<Draft>) => setD({ ...d, ...p });

  const save = async () => {
    const title = d.title.trim();
    if (!title) return;
    const rule = REPEATS.find((r) => r.key === d.repeat);
    const start = new Date(d.start), end = new Date(d.start + d.durMin * MIN);
    const input: EventInput & { start: string; end: string } = {
      title, start: start.toISOString(), end: end.toISOString(), allDay: d.allDay || undefined,
      ...(d.calendarId ? { calendarId: d.calendarId } : {}), location: d.location.trim() || null, notes: d.notes.trim() || null, reminders: d.reminders,
      ...(d.repeat !== "custom" ? { recurrence: rule?.rule ? [rule.rule] : null } : {}),
      ...(target.kind === "new" && target.draft?.todoId ? { todoId: target.draft.todoId } : {}),
    };
    setBusy(true);
    try {
      if (!ev) { onClose(); await createEvent(input); return; }
      let sc: RecurScope = "this";
      if (isRecurring(ev)) { const s = await scope.ask("edit"); if (!s) return; sc = s; }
      const patch: Partial<EventInput> = {};
      const was = draftOf({ kind: "event", event: ev }, calendars);
      if (title !== ev.title) patch.title = title;
      if (d.start !== was.start || d.durMin !== was.durMin) { patch.start = input.start; patch.end = input.end; }
      if (d.calendarId !== ev.calendarId && d.calendarId) patch.calendarId = d.calendarId;
      if ((input.location ?? null) !== (ev.location ?? null)) patch.location = input.location;
      if ((input.notes ?? null) !== (ev.notes ?? null)) patch.notes = input.notes;
      if (JSON.stringify(d.reminders) !== JSON.stringify(ev.reminders)) patch.reminders = d.reminders;
      if (d.repeat !== was.repeat && d.repeat !== "custom") patch.recurrence = input.recurrence;
      onClose();
      if (Object.keys(patch).length) await updateEvent(ev, patch, sc);
    } finally { setBusy(false); }
  };
  const remove = async () => {
    if (!ev) return;
    let sc: RecurScope = "this";
    if (isRecurring(ev)) { const s = await scope.ask("delete"); if (!s) return; sc = s; }
    else {
      const ok = await new Promise<boolean>((res) => Alert.alert(tr("Delete event?"), ev.attendees.length ? tr("Guests will be told it was cancelled.") : undefined,
        [{ text: tr("Cancel"), style: "cancel", onPress: () => res(false) }, { text: tr("Delete"), style: "destructive", onPress: () => res(true) }]));
      if (!ok) return;
    }
    onClose();
    await deleteEvent(ev, sc);
  };
  const ask = () => {
    if (!ev) return;
    const { start, end } = eventSpan(ev);
    onClose();
    router.push(`/?ask=${encodeURIComponent(`About my event "${ev.title}" on ${fmtLongDay(start)} ${fmtTimeRange(start, end)}: `)}` as never);
  };

  // ---------- view ----------
  if (ev && !editing) {
    const { start, end } = eventSpan(ev);
    const prov = providerName(ev.provider);
    const self = ev.attendees.find((a) => a.self);
    return (
      <>
        <Sheet open onClose={onClose} title={ev.title || "(no title)"} testID="event-sheet"
          footer={ev.conferenceUrl ? (
            <Button title={canJoin(ev) ? tr("Join") : tr("Join (opens 5 min before)")} kind={canJoin(ev) ? "primary" : "secondary"} icon="videocam-outline" onPress={() => void Linking.openURL(ev.conferenceUrl!)} testID="event-join" />
          ) : undefined}>
          <View style={st.line}><Dot tone="accent" /><Text style={[type.body, { flex: 1 }]}>{ev.allDay ? `${fmtLongDay(start)} · ${tr("All day")}` : `${fmtLongDay(start)} · ${fmtTimeRange(start, end)}`}</Text></View>
          {cal ? <Text style={[type.small, { marginTop: space(1) }]}>{cal.name}{isRecurring(ev) ? ` · ${tr("Repeats")}` : ""}{ev.syncState === "pending" ? ` · ${tr("Saving…")}` : ev.syncState === "error" ? ` · ${tr("Not saved")}` : ""}</Text> : null}
          {ev.location ? <Press onPress={() => void Linking.openURL(`https://maps.apple.com/?q=${encodeURIComponent(ev.location!)}`)} accessibilityLabel={`${tr("Location")}: ${ev.location}`} role="link" style={[st.line, { marginTop: space(2) }]}><Text style={[type.body, { color: colors.accentStrong }]}>{ev.location}</Text></Press> : null}
          {ev.attendees.length ? (
            <View style={st.gap}>
              <Text style={[type.small, { color: colors.text, fontWeight: weight.semibold }]}>{trn(ev.attendees.length, "one:{n} guest|other:{n} guests")}</Text>
              {ev.attendees.slice(0, 8).map((a) => <Text key={a.email} style={[type.small, { marginTop: 2 }]} numberOfLines={1}>{a.name || a.email}{a.organizer ? ` · ${tr("organizer")}` : ""}{a.response && a.response !== "needsAction" ? ` · ${a.response}` : ""}</Text>)}
              {self && !self.organizer ? (
                <View style={{ marginTop: space(3) }}>
                  <Segmented<"accepted" | "tentative" | "declined"> label={tr("Going?")} testID="event-rsvp"
                    value={ev.myResponse === "accepted" || ev.myResponse === "tentative" || ev.myResponse === "declined" ? ev.myResponse : null}
                    onChange={(r) => void rsvp(ev, r)}
                    options={[{ value: "accepted", label: tr("Yes") }, { value: "tentative", label: tr("Maybe") }, { value: "declined", label: tr("No") }]} />
                </View>
              ) : null}
            </View>
          ) : null}
          {ev.notes ? <Text style={[type.small, st.gap]} selectable>{ev.notes}</Text> : null}
          <View style={st.sep} />
          <View style={{ marginHorizontal: -space(2) }}>
            {ev.editable ? <SheetOption icon="create-outline" label={tr("Edit")} onPress={() => setEditing(true)} testID="event-edit" /> : null}
            <SheetOption icon="sparkles-outline" label={tr("Ask Vixi")} onPress={ask} testID="event-ask" />
            {ev.htmlLink && prov ? <SheetOption icon="open-outline" label={trf("Open in {provider}", { provider: prov })} onPress={() => void Linking.openURL(ev.htmlLink!)} /> : null}
            {ev.editable ? <SheetOption icon="trash-outline" tone="danger" label={tr("Delete")} onPress={() => void remove()} testID="event-delete" /> : null}
          </View>
        </Sheet>
        {scope.node}
      </>
    );
  }

  // ---------- edit / new ----------
  const day = new Date(d.start);
  return (
    <>
      <Sheet open onClose={onClose} title={ev ? tr("Edit event") : tr("New event")} testID="event-edit-sheet" dirty={!!d.title.trim()}
        footer={(
          <View style={{ gap: space(2) }}>
            <Button title={ev ? tr("Save") : tr("Add event")} onPress={() => void save()} busy={busy} disabled={!d.title.trim()} testID="event-save" />
            {ev ? <Button title={tr("Cancel")} kind="ghost" onPress={() => setEditing(false)} /> : null}
          </View>
        )}>
        <Field value={d.title} onChangeText={(v) => set({ title: v })} placeholder={tr("Title")} autoCapitalize="sentences" autoFocus={!ev && !(target.kind === "new" && target.title)} returnKeyType="done" onSubmitEditing={() => void save()}
          accessibilityLabel={tr("Title")} testID="event-title" maxLength={500} />
        <View style={st.row}><Text style={ui.rowTitle}>{tr("Day")}</Text><Stepper label={tr("day")} valueText={fmtLongDay(day)} onStep={(dir) => set({ start: +addDays(d.start, dir) })} testID="event-day" /></View>
        {!d.allDay ? <View style={[st.row, { marginTop: space(2) }]}><Text style={ui.rowTitle}>{tr("Starts")}</Text><Stepper label={tr("start time")} valueText={fmtTime(d.start)} onStep={(dir) => set({ start: d.start + dir * 15 * MIN })} testID="event-start" /></View> : null}
        {!d.allDay ? (
          <>
            <Text style={st.label}>{tr("Length")}</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={st.scroller} contentContainerStyle={st.chips}>
              {LENGTHS.map((m) => <Chip key={m} on={d.durMin === m} label={m < 60 ? `${m} min` : `${m / 60} h`} onPress={() => set({ durMin: m })} />)}
            </ScrollView>
          </>
        ) : null}
        <Text style={[type.small, { marginTop: space(2) }]}>{d.allDay ? tr("All day") : `${fmtTime(d.start)} – ${fmtTime(d.start + d.durMin * MIN)}`}</Text>
        {writable.length > 1 ? (
          <><Text style={st.label}>{tr("Calendar")}</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={st.scroller} contentContainerStyle={st.chips}>
              {writable.map((c) => <Chip key={c.id} on={d.calendarId === c.id} label={c.name} onPress={() => set({ calendarId: c.id })} />)}
            </ScrollView></>
        ) : null}
        <Text style={st.label}>{tr("Repeat")}</Text>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={st.scroller} contentContainerStyle={[st.chips, { alignItems: "center" }]}>
          {REPEATS.map((r) => <Chip key={r.key} on={d.repeat === r.key} label={tr(r.label)} onPress={() => set({ repeat: r.key })} />)}
          {d.repeat === "custom" ? <Pill label={tr("Custom")} /> : null}
        </ScrollView>
        <Text style={st.label}>{tr("Reminder")}</Text>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={st.scroller} contentContainerStyle={st.chips}>
          {REMINDERS.map((r) => <Chip key={r.label} on={JSON.stringify(d.reminders) === JSON.stringify(r.v)} label={tr(r.label)} onPress={() => set({ reminders: r.v })} />)}
        </ScrollView>
        <View style={{ height: space(5) }} />
        <Field label={tr("Location")} value={d.location} onChangeText={(v) => set({ location: v })} autoCapitalize="words" maxLength={1000} />
        <Field label={tr("Notes")} value={d.notes} onChangeText={(v) => set({ notes: v })} multiline autoCapitalize="sentences" maxLength={20_000} />
      </Sheet>
      {scope.node}
    </>
  );
}

/** One choice of a radio group, drawn as the system's filter chip (outlined at rest, ink when picked). */
function Chip({ on, label, onPress }: { on: boolean; label: string; onPress: () => void }) {
  return (
    <Press onPress={onPress} selected={on} accessibilityLabel={label} role="radio" hitSlop={hitSlopFor(height.chip)}
      style={[ui.filterChip, on && { backgroundColor: colors.fill, borderColor: colors.fill }]}>
      <Text style={[ui.chipText, { color: on ? colors.fillFg : colors.textDim }]} numberOfLines={1} maxFontSizeMultiplier={CHROME_MAX_SCALE}>{label}</Text>
    </Press>
  );
}

const st = themed(() => StyleSheet.create({
  line: { flexDirection: "row", alignItems: "center", gap: space(2) },
  gap: { marginTop: space(4) },
  sep: { height: StyleSheet.hairlineWidth, backgroundColor: colors.border, marginTop: space(4), marginBottom: space(2) },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space(3) },
  label: { ...type.small, color: colors.text, fontWeight: weight.medium, marginTop: space(5), marginBottom: space(2) },
  scroller: { marginHorizontal: -space(4), flexGrow: 0 },
  chips: { flexDirection: "row", gap: space(2), paddingHorizontal: space(4) },
}));
