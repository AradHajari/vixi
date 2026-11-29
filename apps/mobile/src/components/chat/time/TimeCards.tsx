// Chat cards for the calendar / todo / automation tools (docs/TIME.md §7.4; tool results from lane D's
// hermes_plugin/{calendar,todos,automations}.py carry `card: {kind, id?, changeId?, deleted?}` plus a compact brief).
// Each finished time tool call with a card renders one card under its step: events with Join / Open / Undo, find-time
// slots that book on tap, inline todo checkboxes, automations with a pause toggle, and the plan-my-day proposal.
// Live data comes from the time cache (lib/time/store) when it has the id; the tool's brief is the fallback.
import type { AutomationDto, TodoDto, ToolCall } from "@hermes/client";
import { nextTriggerRuns } from "@hermes/client";
import { useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { Linking, Pressable, StyleSheet, Text, View } from "react-native";
import Animated from "react-native-reanimated";
import { fmtDateTime, fmtShortDay, fmtTime, fmtTimeRange } from "@time-ui/components/calendar/dates";
import { tr, trn } from "@/i18n";
import { canJoin, runTone, timeCardOf, type TimeCard } from "@/lib/time/core";
import { hermes } from "@/lib/hermes";
import { createEvent, errorText, getTime, loadAutomations, loadEvent, loadSoon, loadTodos, patchAutomation, updateTodo, useTime } from "@/lib/time/store";
import { borderW, colors, font, height, radius, size, space, themed, type, weight } from "@/theme";
import { toast } from "../../Toast";
import type { GlyphName } from "../../Glyph";
import { Button, Card, CheckMark, IconTile, Pill, tap, Toggle } from "../../ui";
import { cardIn } from "../anim";

type J = Record<string, unknown>;
const obj = (v: unknown): J => (v && typeof v === "object" && !Array.isArray(v) ? (v as J) : {});
const arr = (v: unknown): J[] => (Array.isArray(v) ? v.filter((x): x is J => !!x && typeof x === "object") : []);
const s = (v: unknown) => (typeof v === "string" ? v : null);

export function TimeCards({ calls }: { calls: ToolCall[] }) {
  const items = calls
    .filter((c) => c.status === "done")
    .map((c) => ({ c, card: timeCardOf(c.name, c.result?.json) }))
    .filter((x): x is { c: ToolCall; card: TimeCard } => !!x.card);
  if (!items.length) return null;
  return <>{items.map(({ c, card }) => <TimeCardView key={`time-${c.id}`} c={c} card={card} />)}</>;
}

function TimeCardView({ c, card }: { c: ToolCall; card: TimeCard }) {
  const json = obj(c.result?.json);
  switch (card.kind) {
    case "event": return <EventCard card={card} brief={obj(json.event)} />;
    case "events": return <EventsCard json={json} />;
    case "find_time": return <FindTimeCard c={c} json={json} />;
    case "todo": return <TodosCard briefs={[obj(json.todo)]} />;
    case "todos": return <TodosCard briefs={arr(json.todos)} />;
    case "automation": return <AutomationCard card={card} brief={obj(json.automation)} nextRuns={Array.isArray(json.nextRuns) ? json.nextRuns.filter((x): x is string => typeof x === "string") : []} />;
    case "automations": return <AutomationsCard json={json} />;
    case "plan_day": return <PlanDayCard json={json} />;
  }
}

// ---------- pieces ----------

/** The card family's shell: the `Card` surface, a 32 px tile beside the content (todo lists go without one). */
function Shell({ children, glyph, testID }: { children: React.ReactNode; glyph?: GlyphName; testID?: string }) {
  return (
    <Animated.View entering={cardIn()} style={styles.wrap} testID={testID}>
      <Card style={styles.card}>
        {glyph ? <IconTile glyph={glyph} size={32} /> : null}
        <View style={{ flex: 1, minWidth: 0 }}>{children}</View>
      </Card>
    </Animated.View>
  );
}
/** The "when" line; an event or automation shows its own calendar colour as a small dot before it. */
function Sub({ children, color }: { children: string; color?: string | null }) {
  return (
    <View style={styles.subRow}>
      {color ? <View style={[styles.calDot, { backgroundColor: color }]} /> : null}
      <Text style={styles.sub} numberOfLines={2}>{children}</Text>
    </View>
  );
}
function UndoChip({ changeId, after }: { changeId?: string; after?: () => void }) {
  const [done, setDone] = useState(false);
  if (!changeId || done) return null;
  return <Button title={tr("Undo")} kind="ghost" size="md" testID="time-undo" onPress={() => {
    void hermes.time.undo(changeId).then(() => { setDone(true); toast(tr("Undone"), "arrow-undo"); after?.(); }, (e) => toast(errorText(e), "alert-circle"));
  }} />;
}

// ---------- events ----------

function EventCard({ card, brief }: { card: TimeCard; brief: J }) {
  const router = useRouter();
  const cached = useTime((st) => (card.id ? st.events[card.id] : undefined));
  const cals = useTime((st) => st.calendars);
  useEffect(() => { if (!cached && !card.deleted && card.id) void loadEvent(card.id).catch(() => undefined); }, []);
  const title = cached?.title ?? s(brief.title) ?? tr("Event");
  const start = cached?.start ?? s(brief.start);
  const end = cached?.end ?? s(brief.end);
  const allDay = cached?.allDay ?? brief.allDay === true;
  const cal = cals.find((x) => x.id === (cached?.calendarId ?? brief.calendarId));
  const video = cached?.conferenceUrl ?? s(brief.video);
  const when = start ? (allDay ? fmtShortDay(new Date(start.length === 10 ? `${start}T00:00:00` : start)) : end ? `${fmtShortDay(Date.parse(start))} · ${fmtTimeRange(Date.parse(start), Date.parse(end))}` : fmtDateTime(Date.parse(start))) : null;
  const joinable = !!video && !!start && !!end && canJoin({ conferenceUrl: video, start, end });
  const guests = Array.isArray(brief.guests) ? brief.guests.length : cached?.attendees.length ?? 0;
  return (
    <Shell glyph="calendar" testID="time-card-event">
      <Text style={[styles.title, card.deleted && styles.struck]} numberOfLines={2}>{title}</Text>
      {when ? <Sub color={card.deleted ? null : cached?.color ?? cal?.color}>{when}</Sub> : null}
      <Text style={styles.meta} numberOfLines={1}>{[card.deleted ? tr("Deleted") : null, cal?.name, guests ? trn(guests, "one:{n} guest|other:{n} guests") : null, (cached?.syncState ?? brief.sync) === "pending" ? tr("Syncing…") : null].filter(Boolean).join(" · ")}</Text>
      <View style={styles.actions}>
        <UndoChip changeId={card.changeId} after={() => void loadSoon()} />
        {cached?.htmlLink ? <Button title={cached.provider === "microsoft" ? tr("Open in Outlook") : tr("Open in Google")} kind="ghost" size="md" onPress={() => void Linking.openURL(cached.htmlLink!)} /> : null}
        {!card.deleted && card.id ? <Button title={tr("Open")} kind="secondary" size="md" onPress={() => router.push(`/calendar?event=${encodeURIComponent(card.id!)}` as never)} testID="time-open-event" /> : null}
        {joinable ? <Button title={tr("Join")} size="md" onPress={() => void Linking.openURL(video!)} /> : null}
      </View>
    </Shell>
  );
}

/** Items lane D trimmed from a long list (`more`). */
const more = (j: J) => (typeof j.more === "number" && j.more > 0 ? Math.floor(j.more) : 0);

function EventsCard({ json }: { json: J }) {
  const router = useRouter();
  const list = arr(json.events);
  return (
    <Shell glyph="calendar" testID="time-card-events">
      <Text style={styles.title}>{trn(list.length + more(json), "one:{n} event|other:{n} events")}</Text>
      {list.slice(0, 4).map((e, i) => {
        const st = s(e.start);
        return <Text key={i} style={styles.line} numberOfLines={1}>{`${st && st.length > 10 ? fmtTime(Date.parse(st)) : tr("All day")}  ${s(e.title) ?? ""}`}</Text>;
      })}
      <View style={styles.actions}><Button title={tr("Open calendar")} kind="secondary" size="md" onPress={() => router.push("/calendar" as never)} /></View>
    </Shell>
  );
}

function FindTimeCard({ c, json }: { c: ToolCall; json: J }) {
  const [booked, setBooked] = useState<string | null>(null);
  const slots = arr(json.slots).filter((x) => s(x.start) && s(x.end));
  const title = s(c.args?.title) ?? tr("Focus time");
  return (
    <Shell glyph="calendar" testID="time-card-find-time">
      <Text style={styles.title}>{slots.length ? tr("Free times") : tr("No free time found")}</Text>
      <View style={styles.slots}>
        {slots.map((x) => {
          const st = s(x.start)!, en = s(x.end)!;
          const label = `${fmtShortDay(Date.parse(st))} ${fmtTimeRange(Date.parse(st), Date.parse(en))}`;
          return <Button key={st} title={booked === st ? `✓ ${label}` : label} kind="secondary" size="sm" disabled={!!booked && booked !== st} testID="time-slot" onPress={() => {
            if (booked) return;
            setBooked(st);
            void createEvent({ title, start: st, end: en }).then((ev) => { if (ev) toast(tr("Added to your calendar")); else setBooked(null); });
          }} />;
        })}
      </View>
    </Shell>
  );
}

// ---------- todos ----------

function TodoRow({ t }: { t: TodoDto }) {
  const done = !!t.doneAt;
  return (
    <Pressable onPress={() => { tap(); void updateTodo(t, { done: !done }); }} style={styles.todo} accessibilityRole="checkbox" accessibilityState={{ checked: done }} accessibilityLabel={t.title} testID="time-todo">
      <View style={[styles.box, done && styles.boxOn]}>{done ? <CheckMark size={14} color={colors.fillFg} stroke={3} /> : null}</View>
      <Text style={[styles.todoText, done && styles.struck]} numberOfLines={2}>{t.title}</Text>
    </Pressable>
  );
}
function TodosCard({ briefs }: { briefs: J[] }) {
  const router = useRouter();
  const ids = briefs.map((b) => s(b.id)).filter((x): x is string => !!x);
  const todos = useTime((st) => ids.map((id) => st.todos[id]));
  useEffect(() => { if (todos.some((t) => !t)) void loadTodos(); }, []);
  if (!ids.length) return null;
  return (
    <Shell testID="time-card-todos">
      {ids.slice(0, 8).map((id, i) => {
        const t = todos[i];
        if (t) return <TodoRow key={id} t={t} />;
        return <Text key={id} style={styles.todoText} numberOfLines={2}>{s(briefs[i]?.title) ?? ""}</Text>;
      })}
      {ids.length > 8 ? <Text style={styles.meta}>{`+${ids.length - 8}`}</Text> : null}
      <View style={styles.actions}><Button title={tr("Open Today")} kind="secondary" size="md" onPress={() => router.push("/calendar?tab=today" as never)} /></View>
    </Shell>
  );
}

// ---------- automations ----------

function AutomationCard({ card, brief, nextRuns }: { card: TimeCard; brief: J; nextRuns: string[] }) {
  const router = useRouter();
  const a: AutomationDto | undefined = useTime((st) => (card.id ? st.automations[card.id] : undefined));
  useEffect(() => { if (!a && !card.deleted) void loadAutomations(); }, []);
  const name = a?.name ?? s(brief.name) ?? tr("Automation");
  const when = a?.triggerText ?? s(brief.when);
  const runs = nextRuns.length ? nextRuns.map((x) => Date.parse(x)) : a ? nextTriggerRuns(a.trigger, new Date(), 3).map((d) => +d) : [];
  const tone = runTone(a?.lastStatus ?? (s(brief.lastStatus) as AutomationDto["lastStatus"]));
  const active = (a?.state ?? brief.state) === "active";
  return (
    <Shell glyph="clock" testID="time-card-automation">
      <View style={styles.rowBetween}>
        <Text style={[styles.title, { flex: 1 }, card.deleted && styles.struck]} numberOfLines={2}>{name}</Text>
        {a && !card.deleted && (a.state === "active" || a.state === "paused") ? <Toggle value={active} label={tr("Active")} onValueChange={(v) => void patchAutomation(a, { state: v ? "active" : "paused" })} testID="time-auto-toggle" /> : null}
      </View>
      {when ? <Sub color={card.deleted ? null : a?.color}>{when}</Sub> : null}
      {runs.length && !card.deleted ? <Text style={styles.meta}>{`${tr("Next")}: ${runs.slice(0, 3).map((t) => fmtDateTime(t)).join(" · ")}`}</Text> : null}
      {tone ? <View style={{ flexDirection: "row", marginTop: space(2) }}><Pill label={tr(tone.label)} tone={tone.tone === "busy" ? "busy" : tone.tone} /></View> : null}
      <View style={styles.actions}>
        <UndoChip changeId={card.changeId} after={() => void loadAutomations()} />
        {a && !card.deleted ? <Button title={a.showOnCalendar ? tr("Hide from calendar") : tr("Show on calendar")} kind="ghost" size="md" onPress={() => void patchAutomation(a, { showOnCalendar: !a.showOnCalendar })} /> : null}
        {!card.deleted && card.id ? <Button title={tr("Open")} kind="secondary" size="md" onPress={() => router.push(`/automations/${encodeURIComponent(card.id!)}` as never)} testID="time-open-automation" /> : null}
      </View>
    </Shell>
  );
}

function AutomationsCard({ json }: { json: J }) {
  const router = useRouter();
  const list = arr(json.automations);
  return (
    <Shell glyph="clock" testID="time-card-automations">
      <Text style={styles.title}>{trn(list.length + more(json), "one:{n} automation|other:{n} automations")}</Text>
      {list.slice(0, 5).map((x, i) => <Text key={i} style={styles.line} numberOfLines={1}>{`${s(x.name) ?? ""}${s(x.when) ? ` · ${s(x.when)}` : ""}`}</Text>)}
      <View style={styles.actions}><Button title={tr("Open automations")} kind="secondary" size="md" onPress={() => router.push("/automations" as never)} /></View>
    </Shell>
  );
}

// ---------- plan my day ----------

function PlanDayCard({ json }: { json: J }) {
  const blocks = arr(json.blocks).filter((b) => s(b.start) && s(b.end));
  const unplaced = Array.isArray(json.unplaced) ? json.unplaced.length : 0;
  const [state, setState] = useState<"idle" | "busy" | "done" | "gone">("idle");
  if (state === "gone") return null;
  const accept = async () => {
    setState("busy");
    const made = await Promise.all(blocks.map((b) => createEvent({ title: s(b.title) ?? tr("Focus"), start: s(b.start)!, end: s(b.end)!, ...(s(b.todoId) ? { todoId: s(b.todoId)! } : {}) })));
    const ok = made.filter(Boolean).length;
    setState(ok ? "done" : "idle");
    if (ok) { toast(trn(ok, "one:{n} block added|other:{n} blocks added")); void loadTodos(); }
  };
  const todos = getTime().todos;
  return (
    <Shell glyph="calendar" testID="time-card-plan-day">
      <Text style={styles.title}>{tr("Plan for the day")}</Text>
      {blocks.map((b, i) => (
        <View key={i} style={styles.block}>
          <Text style={styles.blockTime}>{fmtTime(Date.parse(s(b.start)!))}</Text>
          <View style={[styles.blockBar, state === "done" && styles.blockBarOn]}>
            <Text style={styles.todoText} numberOfLines={1}>{s(b.title) ?? (s(b.todoId) ? todos[s(b.todoId)!]?.title : null) ?? ""}</Text>
          </View>
        </View>
      ))}
      {unplaced ? <Text style={styles.meta}>{trn(unplaced, "one:{n} todo did not fit today|other:{n} todos did not fit today")}</Text> : null}
      {blocks.length ? (
        <View style={styles.actions}>
          {state === "done" ? <Pill label={tr("Added to your calendar")} tone="ok" /> : (
            <>
              <Button title={tr("Discard")} kind="secondary" size="md" onPress={() => setState("gone")} />
              <Button title={state === "busy" ? tr("Adding…") : tr("Accept all")} size="md" busy={state === "busy"} onPress={() => { if (state === "idle") void accept(); }} testID="time-plan-accept" />
            </>
          )}
        </View>
      ) : null}
    </Shell>
  );
}

const styles = themed(() => StyleSheet.create({
  wrap: { marginTop: space(1), marginBottom: space(2) },
  card: { flexDirection: "row", alignItems: "flex-start", gap: space(3) },
  title: { ...type.heading },
  subRow: { flexDirection: "row", alignItems: "center", gap: space(2), marginTop: 2 },
  calDot: { width: 8, height: 8, borderRadius: 4 },
  sub: { ...type.small, flexShrink: 1 },
  line: { ...type.ui, marginTop: space(1) },
  meta: { fontSize: size.label, lineHeight: 18, color: colors.textDim, fontFamily: font.text, marginTop: 2 },
  struck: { textDecorationLine: "line-through", color: colors.textDim },
  // Footer: quiet actions first, the primary last (right).
  actions: { flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", alignItems: "center", gap: space(2), marginTop: space(4) },
  slots: { flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(3) },
  rowBetween: { flexDirection: "row", alignItems: "center", gap: space(3) },
  todo: { flexDirection: "row", alignItems: "center", gap: space(3), minHeight: height.lg },
  box: { width: 20, height: 20, borderRadius: radius.xs, borderWidth: 1.5, borderColor: colors.borderStrong, alignItems: "center", justifyContent: "center" },
  boxOn: { backgroundColor: colors.fill, borderColor: colors.fill },
  todoText: { flex: 1, fontSize: size.ui, lineHeight: 20, fontWeight: weight.medium, color: colors.text, fontFamily: font.text },
  block: { flexDirection: "row", alignItems: "center", gap: space(2), marginTop: space(2) },
  blockTime: { width: 64, fontSize: size.label, color: colors.textDim, fontFamily: font.text, fontVariant: ["tabular-nums"] },
  // A proposed block is dashed; once accepted it becomes a solid soft block.
  blockBar: { flex: 1, minHeight: height.md, justifyContent: "center", paddingHorizontal: space(3), paddingVertical: 6, borderRadius: radius.sm, borderWidth: borderW, borderStyle: "dashed", borderColor: colors.borderStrong },
  blockBarOn: { borderStyle: "solid", borderColor: "transparent", backgroundColor: colors.hover },
}));
