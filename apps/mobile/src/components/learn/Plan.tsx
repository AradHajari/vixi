// Study plan timeline: sessions in order with a ring per item; finished ones are muted with a check (not struck
// through). Tapping the circle marks a session done.
import type { PlanItem, StudyPlan } from "@hermes/protocol";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { colors, space, type, themed } from "@/theme";
import { CheckMark, tap } from "../ui";
import { shortDate, ToolTile, type Tool } from "./kit";

const ACT: Record<PlanItem["activity"], { tool: Tool; label: string }> = {
  notes: { tool: "notes", label: "Notes" }, cards: { tool: "cards", label: "Flashcards" }, quiz: { tool: "quiz", label: "Quiz" },
  test: { tool: "test", label: "Practice test" }, tutor: { tool: "tutor", label: "Vixi" },
};

export function PlanTimeline({ plan, onToggle, onOpen, compact }: { plan: StudyPlan; onToggle?: (item: PlanItem) => void; onOpen?: (item: PlanItem) => void; compact?: boolean }) {
  return (
    <View testID="plan-timeline">
      {plan.items.map((it, i) => {
        const a = ACT[it.activity];
        const last = i === plan.items.length - 1;
        return (
          <View key={it.id} style={s.item} testID={`plan-item-${i}`}>
            <View style={s.rail}>
              <Pressable disabled={!onToggle} onPress={() => { tap(); onToggle?.(it); }} hitSlop={8} accessibilityRole="checkbox" accessibilityState={{ checked: !!it.done }}
                accessibilityLabel={`Mark ${it.title} ${it.done ? "not done" : "done"}`} testID={`plan-toggle-${i}`}
                style={[s.dot, it.done ? { backgroundColor: colors.success, borderColor: colors.success } : null]}>
                {it.done ? <CheckMark size={14} color="#FFFFFF" stroke={3} /> : null}
              </Pressable>
              {!last ? <View style={s.line} /> : null}
            </View>
            <Pressable style={[s.body, !last && { paddingBottom: space(compact ? 4 : 5) }]} disabled={!onOpen || !it.ref} onPress={() => onOpen?.(it)}>
              <Text style={[type.body, { fontWeight: "500" }, it.done && { color: colors.textDim }]} numberOfLines={2}>{it.title}</Text>
              <View style={s.meta}>
                <ToolTile tool={a.tool} size={24} /><Text style={[type.small, { color: colors.text, fontWeight: "500" }]}>{a.label}</Text>
                <Text style={type.small}>{[it.at ? shortDate(it.at) : null, `${it.minutes} min`].filter(Boolean).join(" · ")}</Text>
              </View>
            </Pressable>
          </View>
        );
      })}
    </View>
  );
}

const s = themed(() => StyleSheet.create({
  item: { flexDirection: "row", gap: space(3) },
  rail: { alignItems: "center", width: 24 },
  dot: { width: 24, height: 24, borderRadius: 12, borderWidth: 1.5, borderColor: colors.borderStrong, alignItems: "center", justifyContent: "center" },
  line: { flex: 1, width: 1, backgroundColor: colors.border, marginVertical: 4 },
  body: { flex: 1, paddingTop: 1 },
  meta: { flexDirection: "row", alignItems: "center", gap: space(2), marginTop: 6 },
}));
