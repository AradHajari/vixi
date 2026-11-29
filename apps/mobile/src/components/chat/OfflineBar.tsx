// Offline states for the chat: a slim banner when there is no signal, and (on the home screen, which shows only the
// latest answer) the list of messages waiting to send.
import { Ionicons } from "@expo/vector-icons";
import { Pressable, StyleSheet, Text, View } from "react-native";
import Animated, { FadeIn, FadeOut } from "react-native-reanimated";
import type { OutboxEntry } from "@/lib/trust/outbox";
import { DURATION, motion } from "@/lib/motion";
import { colors, font, radius, size, space, themed, weight } from "@/theme";
import { tap } from "../ui";

export function OfflineBar({ online, waiting }: { online: boolean; waiting: number }) {
  if (online && !waiting) return null;
  const text = !online
    ? waiting ? `No signal. ${waiting === 1 ? "1 message is" : `${waiting} messages are`} waiting and will send when you're back online.` : "No signal. Messages you write are kept and sent when you're back online."
    : `Sending ${waiting === 1 ? "1 waiting message" : `${waiting} waiting messages`}…`;
  return (
    <Animated.View entering={motion(FadeIn.duration(DURATION.base))} exiting={motion(FadeOut.duration(DURATION.fast))} style={styles.bar} testID="offline-bar" accessibilityLiveRegion="polite" accessibilityRole="alert">
      <Ionicons name={online ? "cloud-upload-outline" : "cloud-offline-outline"} size={16} color={colors.warnText} />
      <Text style={styles.text}>{text}</Text>
    </Animated.View>
  );
}

export function QueuedList({ entries, onRetry, onDiscard }: { entries: OutboxEntry[]; onRetry: (id: string) => void; onDiscard: (id: string) => void }) {
  if (!entries.length) return null;
  return (
    <View style={{ marginTop: space(3), gap: space(2) }} testID="queued-list">
      {entries.map((e) => (
        <View key={e.id} style={styles.item} testID={`queued-${e.state}`}>
          <Text style={styles.msg} numberOfLines={2}>{e.text || "Attachment"}</Text>
          <View style={styles.row}>
            <Ionicons name={e.state === "failed" ? "alert-circle" : "time-outline"} size={14} color={e.state === "failed" ? colors.dangerText : colors.textDim} />
            <Text style={[styles.meta, e.state === "failed" && { color: colors.dangerText }]}>{e.state === "failed" ? "Not sent" : e.state === "sending" ? "Sending…" : "Waiting for signal"}</Text>
            {e.state === "failed" ? <Pressable onPress={() => { tap(); onRetry(e.id); }} hitSlop={12} accessibilityRole="button" accessibilityLabel="Retry sending"><Text style={styles.link}>Retry</Text></Pressable> : null}
            {e.state !== "sending" ? <Pressable onPress={() => { tap(); onDiscard(e.id); }} hitSlop={12} accessibilityRole="button" accessibilityLabel="Delete this message"><Text style={[styles.link, e.state === "failed" ? { color: colors.dangerText } : { color: colors.textDim }]}>{e.state === "failed" ? "Delete" : "Cancel"}</Text></Pressable> : null}
          </View>
        </View>
      ))}
    </View>
  );
}

const styles = themed(() => StyleSheet.create({
  // Amber: the one real caution above the composer.
  bar: { flexDirection: "row", alignItems: "center", gap: space(2), marginHorizontal: space(3), marginBottom: space(2), paddingHorizontal: space(3), paddingVertical: space(2), minHeight: 36, borderRadius: radius.md, backgroundColor: colors.warnSoft },
  text: { flex: 1, fontSize: size.label, lineHeight: 18, color: colors.text, fontFamily: font.text },
  item: { padding: space(3), borderRadius: radius.field, backgroundColor: colors.hover },
  msg: { fontSize: size.read, lineHeight: 22, color: colors.text, fontFamily: font.text },
  row: { flexDirection: "row", alignItems: "center", gap: space(2), marginTop: space(1), minHeight: 20 },
  meta: { flex: 1, fontSize: size.caption, lineHeight: 16, color: colors.textDim, fontFamily: font.text },
  link: { fontSize: size.label, fontWeight: weight.medium, color: colors.text, fontFamily: font.text, marginLeft: space(2) },
}));
