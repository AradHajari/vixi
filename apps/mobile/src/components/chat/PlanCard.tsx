// The agent's plan (the `todo` tool): the latest list of the turn, merge-aware.
import { memo } from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import Animated, { LinearTransition } from "react-native-reanimated";
import type { ToolCall } from "@hermes/client";
import { DURATION, motion } from "@/lib/motion";
import { colors, radius, size, space, themed, type, weight } from "@/theme";
import { Glyph } from "../Glyph";
import { Card, CheckMark, IconTile } from "../ui";
import { cardIn, fade } from "./anim";

export interface PlanItem { id: string; text: string; status: "pending" | "in_progress" | "completed" | "cancelled" }

/** A todo-list call ("todo", "todo_list", or anything carrying a `todos` array). Not a name match: a connector tool such as
 * a Todoist `*_todo_*` call is not a plan. */
export const isPlanCall = (c: ToolCall) => c.name === "todo" || c.name === "todo_list" || Array.isArray(c.args?.todos);

/** The turn's plan: each todo call replaces the list, or (merge: true) updates/adds items by id. */
export function planOf(calls: ToolCall[]): PlanItem[] {
  let plan: PlanItem[] = [];
  for (const c of calls) {
    if (!isPlanCall(c)) continue;
    const raw = (c.args?.todos ?? (c.result?.json as { todos?: unknown } | undefined)?.todos) as unknown;
    if (!Array.isArray(raw)) continue;
    const items = raw.map((x, n): PlanItem => {
      const o = (x ?? {}) as Record<string, unknown>;
      const s = String(o.status ?? "pending");
      return { id: String(o.id ?? n), text: String(o.content ?? o.text ?? ""), status: s === "completed" || s === "in_progress" || s === "cancelled" ? s : "pending" };
    });
    if (c.args?.merge === true) {
      for (const it of items) {
        const i = plan.findIndex((p) => p.id === it.id);
        if (i >= 0) plan[i] = { ...plan[i]!, ...(it.text ? { text: it.text } : {}), status: it.status }; else if (it.text) plan.push(it);
      }
    } else plan = items.filter((p) => p.text);
  }
  return plan;
}

// One of the card family (web twin: apps/website plan-card.tsx): tile + "Plan" + "N of M done", a thin accent progress
// line, then the steps: a drawn check when finished, a small spinner on the running one, an empty ring while pending.
// Always open; cancelled steps are dimmed and left out of the count.
export const PlanCard = memo(function PlanCard({ items, live }: { items: PlanItem[]; live: boolean }) {
  if (!items.length) return null;
  const steps = items.filter((i) => i.status !== "cancelled");
  const done = steps.filter((i) => i.status === "completed").length;
  const pct = steps.length ? (done / steps.length) * 100 : 0;
  return (
    <Animated.View entering={cardIn()} layout={motion(LinearTransition.duration(DURATION.base))} style={styles.wrap} testID="plan-card"
      accessibilityLabel={`Plan, ${done} of ${steps.length} done`}>
      <Card>
        <View style={styles.head}>
          <IconTile glyph="list" size={32} />
          <Text style={[type.heading, { flex: 1 }]} numberOfLines={1}>Plan</Text>
          <Text style={styles.count} accessibilityLiveRegion="polite">{`${done} of ${steps.length} done`}</Text>
        </View>
        <View style={styles.bar}><View style={[styles.fill, { width: `${pct}%` }]} /></View>
        {items.map((p) => {
          const running = p.status === "in_progress" && live;
          return (
            <Animated.View key={p.id} entering={fade(DURATION.base)} style={[styles.row, p.status === "cancelled" && { opacity: 0.55 }]}>
              <View style={styles.mark}>
                {p.status === "completed" ? <CheckMark size={16} color={colors.successText} />
                  : p.status === "cancelled" ? <Glyph name="x" size={12} color={colors.textDim} stroke={2.2} />
                  : running ? <ActivityIndicator size="small" color={colors.textDim} style={styles.spin} />
                  : <View style={[styles.ring, p.status === "in_progress" && { borderColor: colors.text }]} />}
              </View>
              <Text style={[styles.text, (p.status === "completed" || p.status === "cancelled") && { color: colors.textDim }, p.status === "in_progress" && { fontWeight: weight.medium }]}>{p.text}</Text>
            </Animated.View>
          );
        })}
      </Card>
    </Animated.View>
  );
});

const styles = themed(() => StyleSheet.create({
  wrap: { marginBottom: space(3), alignSelf: "stretch" },
  head: { flexDirection: "row", alignItems: "center", gap: space(3) },
  count: { ...type.small, fontVariant: ["tabular-nums"] },
  bar: { height: 4, marginTop: space(3), marginBottom: space(1), borderRadius: radius.full, backgroundColor: colors.hover, overflow: "hidden" },
  fill: { height: 4, borderRadius: radius.full, backgroundColor: colors.accent },
  row: { flexDirection: "row", alignItems: "flex-start", gap: space(3), minHeight: 36, paddingVertical: space(2) },
  mark: { width: 20, height: 20, alignItems: "center", justifyContent: "center" },
  ring: { width: 14, height: 14, borderRadius: 7, borderWidth: 1.5, borderColor: colors.borderStrong },
  spin: { transform: [{ scale: 0.6 }], width: 16, height: 16 },
  text: { flex: 1, ...type.ui, fontSize: size.ui },
}));
