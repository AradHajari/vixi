import { Pressable, StyleSheet, Text, View } from "react-native";
import { Glyph } from "@/components/Glyph";
import { IconButton } from "@/components/ui";
import { stageInfo, type Agent } from "@/lib/work";
import { colors, height, space, type } from "@/theme";
import { Avatar, Chip, haptic } from "./ui";

/** A teammate in a list: avatar, name, job line, stage badge, and (when allowed) a quick "give a task" button. */
export function TeammateRow({ a, first, onPress, onTask }: { a: Agent; first?: boolean; onPress: () => void; onTask?: () => void }) {
  const st = stageInfo(a.stage);
  const open = () => { haptic.tap(); onPress(); };
  return (
    <View>
      {first ? null : <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: colors.border, marginLeft: 44 }} />}
      <View style={{ flexDirection: "row", alignItems: "center", gap: space(2) }}>
        <Pressable testID={`teammate-${a.id}`} onPress={open} accessibilityRole="button" accessibilityLabel={`${a.name}, ${st.label}`}
          accessibilityActions={onTask ? [{ name: "task", label: "Give a task" }] : undefined}
          onAccessibilityAction={(e) => { if (e.nativeEvent.actionName === "task") onTask?.(); }}
          style={({ pressed }) => [{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: space(3), minHeight: height.row, paddingVertical: 10, opacity: pressed ? 0.7 : 1 }]}>
          <Avatar name={a.name} agent />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={[type.body, { lineHeight: 20, fontWeight: "500" }]} numberOfLines={1}>{a.name}</Text>
            <Text style={[type.small, { marginTop: 1 }]} numberOfLines={1}>{a.summary ?? a.job.split(/[.\n]/)[0]}</Text>
          </View>
          <Chip label={st.label} tone={st.tone === "accent" ? "dim" : st.tone} />
          {onTask ? null : <Glyph name="chevron" size={14} color={colors.placeholder} stroke={2} />}
        </Pressable>
        {onTask ? <IconButton icon="add" label={`Give ${a.name} a task`} onPress={onTask} testID={`teammate-task-${a.id}`} size={32} bg={colors.hover} color={colors.text} round /> : null}
      </View>
    </View>
  );
}
