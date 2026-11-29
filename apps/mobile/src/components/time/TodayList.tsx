// Today (docs/TIME.md §7.2): add row (natural language "!high #List"), sections Overdue / Today / Vixi is working on /
// Anytime / Done today, a spring checkbox with a light haptic and strike-through, swipe right = done, swipe left =
// schedule (later today / tomorrow), long-press menu, drag the grip to reorder within a section (fractional sort keys),
// "All done for today", and Plan my day (ghost blocks → Accept all).
import type { TodoDto } from "@hermes/client";
import { Ionicons } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import { memo, useCallback, useMemo, useRef, useState } from "react";
import { Alert, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import Swipeable, { type SwipeableMethods } from "react-native-gesture-handler/ReanimatedSwipeable";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, { runOnJS, useAnimatedStyle, useSharedValue, withSequence, withSpring, withTiming } from "react-native-reanimated";
import { fmtTime, fmtTimeRange } from "@time-ui/components/calendar/dates";
import { todaySections, type TodoSection } from "@time-ui/lib/time-store";
import { tr, trn } from "@/i18n";
import { toast } from "@/components/Toast";
import { Button, Empty, Field, Pill, Press, SkeletonRows } from "@/components/ui";
import { haptics } from "@/lib/haptics";
import { hermes } from "@/lib/hermes";
import { REDUCED_MOTION } from "@/lib/motion";
import { lastOneDone, localDay, parseTodoText } from "@/lib/time/core";
import { addTodo, createEvent, deleteTodo, dispatch, errorText, loadTodos, planTodo, reorderTodo, updateTodo, useTime } from "@/lib/time/store";
import { colors, font, radius, size, space, themed, type, weight } from "@/theme";

const SECTIONS: Array<{ key: TodoSection; label: string }> = [
  { key: "overdue", label: "Overdue" }, { key: "today", label: "Today" }, { key: "vixi", label: "Vixi is working on" }, { key: "anytime", label: "Anytime" },
];

export function TodayList({ onOpenEvent }: { onOpenEvent?: (eventId: string) => void }) {
  const router = useRouter();
  const today = localDay();
  const todos = useTime((s) => Object.values(s.todos));
  const lists = useTime((s) => s.lists);
  const ghosts = useTime((s) => s.ghosts.filter((g) => g.source === "plan_day"));
  const loaded = useTime((s) => s.todosLoaded);
  const sec = useMemo(() => todaySections(todos, today), [todos, today]);
  const [text, setText] = useState("");
  const [showDone, setShowDone] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [planning, setPlanning] = useState(false);
  const open = useRef<SwipeableMethods | null>(null);

  const add = () => {
    const raw = text.trim();
    if (!raw) return;
    const p = parseTodoText(raw);
    const list = p.listName ? lists.find((l) => l.name.toLowerCase() === p.listName!.toLowerCase()) : undefined;
    setText("");
    haptics.send();
    void addTodo({ title: p.title, priority: p.priority, plannedFor: today, ...(list ? { listId: list.id } : {}) });
  };
  const check = useCallback((t: TodoDto) => {
    const done = !t.doneAt;
    if (done) {
      haptics.success();
      const openToday = [...sec.overdue, ...sec.today];
      if (lastOneDone(openToday, t.id)) toast(tr("All done for today"), "sparkles");
    } else haptics.tap();
    void updateTodo(t, { done });
  }, [sec]);
  const menu = useCallback((t: TodoDto) => {
    Alert.alert(t.title, undefined, [
      { text: tr("Do tomorrow"), onPress: () => void planTodo(t, "tomorrow") },
      { text: tr("Delete"), style: "destructive", onPress: () => void deleteTodo(t) },
      { text: tr("Cancel"), style: "cancel" },
    ]);
  }, []);
  const plan = async () => {
    setPlanning(true);
    try {
      const p = await hermes.time.planDay(today);
      if (!p.blocks.length) { toast(tr("No free time left today"), "time-outline"); return; }
      dispatch({ t: "ghosts", ghosts: p.blocks.map((b) => ({ id: `plan_${b.todoId}`, title: b.title, start: b.start, end: b.end, source: "plan_day" as const, todoId: b.todoId })) });
    } catch (e) { toast(errorText(e), "alert-circle"); } finally { setPlanning(false); }
  };
  const acceptAll = async () => {
    const gs = ghosts;
    dispatch({ t: "ghosts", ghosts: [] });
    haptics.success();
    await Promise.all(gs.map((g) => createEvent({ title: g.title, start: g.start, end: g.end, ...(g.todoId ? { todoId: g.todoId } : {}) })));
    void loadTodos();
  };

  const empty = loaded && !sec.overdue.length && !sec.today.length && !sec.vixi.length && !sec.anytime.length;
  return (
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingHorizontal: space(4), paddingBottom: space(24) }}
      refreshControl={<RefreshControl tintColor={colors.textDim} refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await loadTodos(); setRefreshing(false); }} />}>
      <View style={{ marginTop: space(3) }}>
        <Field value={text} onChangeText={setText} onSubmitEditing={add} returnKeyType="done" blurOnSubmit={false} placeholder={tr("Add a todo… (!high #List)")} autoCapitalize="sentences"
          accessibilityLabel={tr("Add a todo")} testID="today-add" maxLength={500} />
      </View>
      <View style={st.planRow}>
        {ghosts.length ? (
          <>
            <Text style={[type.small, { flex: 1 }]}>{trn(ghosts.length, "one:{n} block suggested|other:{n} blocks suggested")}</Text>
            <Button size="sm" kind="ghost" title={tr("Discard")} onPress={() => dispatch({ t: "ghosts", ghosts: [] })} />
            <Button size="sm" kind="primary" title={tr("Accept all")} onPress={() => void acceptAll()} testID="plan-accept" />
          </>
        ) : <Button size="sm" kind="secondary" icon="sparkles-outline" title={tr("Plan my day")} busy={planning} onPress={() => void plan()} testID="plan-day" />}
      </View>
      {ghosts.map((g) => (
        <View key={g.id} style={st.ghost}><Text style={st.ghostTime}>{fmtTimeRange(Date.parse(g.start), Date.parse(g.end))}</Text><Text style={st.ghostTitle} numberOfLines={1}>{g.title}</Text></View>
      ))}
      {!loaded && !todos.length ? <View style={{ marginTop: space(6) }}><SkeletonRows n={4} /></View> : null}
      {empty ? <Empty icon="checkmark-done-outline" title={tr("Nothing on today")} body={tr("Add a todo above, or ask Vixi to plan your day.")} /> : null}
      {SECTIONS.map(({ key, label }) => sec[key].length ? (
        <View key={key}>
          <Text style={[st.sec, key === "overdue" && { color: colors.dangerText }]} accessibilityRole="header">{tr(label)}</Text>
          <ReorderList items={sec[key]} enabled={key !== "vixi"} render={(t, grip) => (
            <TodoRow t={t} openRef={open} onCheck={check} onMenu={menu} grip={grip}
              onOpen={t.sessionId ? () => router.push(`/session/${t.sessionId}` as never) : t.scheduledEventId && onOpenEvent ? () => onOpenEvent(t.scheduledEventId!) : undefined} />
          )} />
        </View>
      ) : null)}
      {sec.done.length ? (
        <Press onPress={() => setShowDone((v) => !v)} accessibilityLabel={`${tr("Done today")}, ${sec.done.length}`} style={st.doneHead} haptic={false}>
          <Text style={st.sec}>{`${tr("Done today")} · ${sec.done.length}`}</Text>
          <Ionicons name={showDone ? "chevron-up" : "chevron-down"} size={14} color={colors.textDim} style={{ marginTop: space(5) }} />
        </Press>
      ) : null}
      {showDone ? sec.done.map((t) => <TodoRow key={t.id} t={t} openRef={open} onCheck={check} onMenu={menu} />) : null}
    </ScrollView>
  );
}

/**
 * A section whose rows reorder by dragging their grip: the dragged row follows the finger, the rows it passes slide out of
 * the way (UI thread), and on release the todo gets a sort key between its new neighbours.
 */
function ReorderList({ items, enabled, render }: { items: TodoDto[]; enabled: boolean; render: (t: TodoDto, grip: React.ReactNode) => React.ReactNode }) {
  const heights = useSharedValue<number[]>([]);
  const active = useSharedValue(-1);
  const target = useSharedValue(-1);
  const dragY = useSharedValue(0);
  const ids = items.map((t) => t.id).join(",");
  const commit = useCallback((from: number, to: number) => {
    if (from === to || from < 0 || to < 0) return;
    const rest = items.filter((_, i) => i !== from);
    const t = items[from]!;
    haptics.tap();
    void reorderTodo(t, rest[to - 1] ?? null, rest[to] ?? null);
  }, [items]);
  return (
    <View key={ids}>
      {items.map((t, i) => (
        <ReorderRow key={t.id} index={i} count={items.length} heights={heights} active={active} target={target} dragY={dragY} enabled={enabled && items.length > 1} onDrop={commit}>
          {(grip) => render(t, grip)}
        </ReorderRow>
      ))}
    </View>
  );
}

type SV<T> = ReturnType<typeof useSharedValue<T>>;
function ReorderRow({ index, count, heights, active, target, dragY, enabled, onDrop, children }: {
  index: number; count: number; heights: SV<number[]>; active: SV<number>; target: SV<number>; dragY: SV<number>; enabled: boolean;
  onDrop: (from: number, to: number) => void; children: (grip: React.ReactNode) => React.ReactNode;
}) {
  const pan = Gesture.Pan().enabled(enabled).activeOffsetY([-4, 4]).failOffsetX([-24, 24])
    .onStart(() => { active.value = index; target.value = index; dragY.value = 0; })
    .onUpdate((g) => {
      dragY.value = g.translationY;
      // The slot whose middle the dragged row's middle has passed.
      const h = heights.value;
      let top = 0;
      for (let k = 0; k < index; k++) top += h[k] ?? 0;
      const mid = top + g.translationY + (h[index] ?? 0) / 2;
      let acc = 0, slot = count - 1;
      for (let k = 0; k < count; k++) { if (k === index) continue; const hk = h[k] ?? 0; if (mid < acc + hk / 2) { slot = k < index ? k : k - 1; break; } acc += hk; slot = k < index ? k + 1 : k; }
      target.value = Math.max(0, Math.min(count - 1, slot));
    })
    .onEnd(() => { runOnJS(onDrop)(index, target.value); })
    .onFinalize(() => { active.value = -1; target.value = -1; dragY.value = 0; });
  const style = useAnimatedStyle(() => {
    const a = active.value, to = target.value, h = heights.value[a] ?? 0;
    if (a < 0) return { transform: [{ translateY: 0 }], zIndex: 0, shadowOpacity: 0 };
    if (a === index) return { transform: [{ translateY: dragY.value }], zIndex: 10, shadowOpacity: 0.12 };
    const shift = a < index && index <= to ? -h : to <= index && index < a ? h : 0;
    return { transform: [{ translateY: withTiming(shift, { duration: REDUCED_MOTION ? 0 : 140 }) }], zIndex: 0, shadowOpacity: 0 };
  });
  const grip = enabled ? (
    <GestureDetector gesture={pan}>
      <View style={st.grip} accessibilityLabel={tr("Reorder")} accessibilityHint={tr("Drag up or down to reorder")} hitSlop={8}>
        <Ionicons name="reorder-two" size={18} color={colors.placeholder} />
      </View>
    </GestureDetector>
  ) : null;
  return (
    <Animated.View style={[st.reorderRow, style]} onLayout={(e) => { const hh = e.nativeEvent.layout.height; const arr = heights.value.slice(); arr[index] = hh; heights.value = arr; }}>
      {children(grip)}
    </Animated.View>
  );
}

const TodoRow = memo(function TodoRow({ t, openRef, onCheck, onMenu, onOpen, grip }: {
  t: TodoDto; openRef: React.MutableRefObject<SwipeableMethods | null>; onCheck: (t: TodoDto) => void; onMenu: (t: TodoDto) => void; onOpen?: () => void; grip?: React.ReactNode;
}) {
  const ref = useRef<SwipeableMethods | null>(null);
  const done = !!t.doneAt;
  const time = t.dueAt ? fmtTime(Date.parse(t.dueAt)) : null;
  const left = () => <View style={[st.swipe, { backgroundColor: colors.successSoft, alignItems: "flex-start" }]}><Ionicons name="checkmark" size={20} color={colors.successText} /></View>;
  const right = () => (
    <View style={{ flexDirection: "row" }}>
      <Press onPress={() => { ref.current?.close(); void planTodo(t, "today"); }} accessibilityLabel={tr("Today")} style={[st.swipeBtn, { backgroundColor: colors.surface3 }]}><Text style={[st.swipeText, { color: colors.text }]}>{tr("Today")}</Text></Press>
      <Press onPress={() => { ref.current?.close(); void planTodo(t, "tomorrow"); }} accessibilityLabel={tr("Tomorrow")} style={[st.swipeBtn, { backgroundColor: colors.fill }]}><Text style={[st.swipeText, { color: colors.fillFg }]}>{tr("Tomorrow")}</Text></Press>
    </View>
  );
  return (
    <Swipeable ref={(r) => { ref.current = r; }} friction={2} leftThreshold={70} rightThreshold={40} overshootLeft={false}
      renderLeftActions={done ? undefined : left} renderRightActions={done ? undefined : right}
      onSwipeableWillOpen={(dir) => { if (openRef.current && openRef.current !== ref.current) openRef.current.close(); openRef.current = ref.current; // "right" = the row moved right (left actions showing): complete.
        if (dir === "right") { ref.current?.close(); onCheck(t); } }}>
      <View style={st.row}>
        <Check done={done} onPress={() => onCheck(t)} label={t.title} />
        <Press onPress={onOpen} onLongPress={() => onMenu(t)} haptic={false} disabled={!onOpen} dim={false} accessibilityLabel={t.title} accessibilityHint={tr("Long-press for more")} style={{ flex: 1 }}>
          <Text style={[st.title, done && st.titleDone]} numberOfLines={2}>{t.title}</Text>
          {time || t.priority >= 2 || t.carriedOver || t.syncState !== "synced" || t.runStatus ? (
            <View style={st.meta}>
              {time ? <Text style={type.small}>{time}</Text> : null}
              {t.priority === 3 ? <Pill label={tr("High")} tone="bad" /> : t.priority === 2 ? <Pill label={tr("Medium")} tone="warn" /> : null}
              {t.carriedOver ? <Pill label={tr("Carried over")} /> : null}
              {t.runStatus === "running" ? <Pill label={tr("Working")} tone="busy" /> : t.runStatus === "needs_input" ? <Pill label={tr("Needs you")} tone="warn" /> : null}
              {t.syncState === "pending" ? <View style={st.syncDot} /> : t.syncState === "error" ? <Pill label={tr("Not saved")} tone="bad" /> : null}
            </View>
          ) : null}
        </Press>
        {grip}
      </View>
    </Swipeable>
  );
});

/** The spring checkbox: pops 1 → 1.25 → 1 on check, fills green with a tick. */
function Check({ done, onPress, label }: { done: boolean; onPress: () => void; label: string }) {
  const s = useSharedValue(1);
  const a = useAnimatedStyle(() => ({ transform: [{ scale: s.value }] }));
  const press = () => {
    if (!REDUCED_MOTION && !done) s.value = withSequence(withSpring(1.25, { damping: 8, stiffness: 420 }), withSpring(1, { damping: 12, stiffness: 300 }));
    onPress();
  };
  return (
    <Press onPress={press} haptic={false} role="checkbox" selected={done} accessibilityLabel={label} hitSlop={10} style={{ padding: 2 }}>
      <Animated.View style={[st.box, done && st.boxOn, a]}>{done ? <Ionicons name="checkmark" size={14} color="#fff" /> : null}</Animated.View>
    </Press>
  );
}

const st = themed(() => StyleSheet.create({
  planRow: { flexDirection: "row", alignItems: "center", gap: space(2) },
  ghost: { flexDirection: "row", gap: space(3), alignItems: "center", marginTop: space(2), paddingHorizontal: space(3), minHeight: 44, borderRadius: radius.sm, backgroundColor: colors.accentSoft },
  ghostTime: { fontSize: size.caption, color: colors.accentStrong, fontWeight: weight.semibold, fontFamily: font.text, fontVariant: ["tabular-nums"] },
  ghostTitle: { flex: 1, fontSize: size.ui, color: colors.text, fontFamily: font.text },
  sec: { marginTop: space(6), marginBottom: space(1), fontSize: size.label, fontWeight: weight.semibold, letterSpacing: -0.05, color: colors.textDim, fontFamily: font.text },
  doneHead: { flexDirection: "row", alignItems: "center", gap: space(2) },
  reorderRow: { backgroundColor: colors.bg, shadowColor: "#000", shadowOffset: { width: 0, height: 4 }, shadowRadius: 10 },
  grip: { width: 32, alignSelf: "stretch", alignItems: "center", justifyContent: "center", marginEnd: -space(2) },
  row: { flexDirection: "row", alignItems: "center", gap: space(3), paddingVertical: space(3), minHeight: 52, backgroundColor: colors.bg, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  title: { fontSize: size.read, lineHeight: 20, color: colors.text, fontFamily: font.text },
  titleDone: { color: colors.textFaint, textDecorationLine: "line-through" },
  meta: { flexDirection: "row", alignItems: "center", gap: space(2), marginTop: 4, flexWrap: "wrap" },
  box: { width: 22, height: 22, borderRadius: 11, borderWidth: 1.5, borderColor: colors.borderStrong, alignItems: "center", justifyContent: "center" },
  boxOn: { backgroundColor: colors.success, borderColor: colors.success },
  syncDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: colors.warning },
  swipe: { flex: 1, justifyContent: "center", paddingHorizontal: space(5) },
  swipeBtn: { width: 84, justifyContent: "center", alignItems: "center" },
  swipeText: { fontWeight: weight.semibold, fontSize: size.label, fontFamily: font.text },
}));
