// The quiet row above the chat composer: due flashcards and what the chat is about. There is no study-mode chip: Vixi picks
// Explain / Socratic / Cram itself, when the student asks or from what it remembers (contract §4 still carries a teacher-set mode).
import { Ionicons } from "@expo/vector-icons";
import type { TutorMode } from "@hermes/protocol";
import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { edu } from "@/lib/learn/api";
import type { ChipState } from "@/lib/learn/studyMode";
import { colors, radius, space, type, themed } from "@/theme";
import { tap } from "../ui";

/** Due flashcards across all decks; refreshed whenever the chat regains focus (after a review modal closes). */
function useDueCount() {
  const [n, setN] = useState(0);
  useFocusEffect(useCallback(() => {
    let live = true;
    edu.reviewDue({ limit: 1 }).then((d) => { if (live) setN(d.counts.new + d.counts.learning + d.counts.review); }, () => undefined);
    return () => { live = false; };
  }, []));
  return n;
}

/**
 * The quiet row above the chat composer: "N cards due · Review" (opens the review modal)
 * and what the chat is about (a set or class), when it is about one.
 */
export function StudyBar({ state, onChange, context }: { state: ChipState; onChange: (m: TutorMode | null) => void; context?: string | null }) {
  const router = useRouter();
  const due = useDueCount();
  return (
    <View style={s.row}>
      {due ? (
        <Pressable testID="due-chip" accessibilityRole="button" accessibilityLabel={`${due} cards due. Review`} onPress={() => { tap(); router.push("/learn/review"); }} style={s.chip}>
          <Ionicons name="albums-outline" size={13} color={colors.textDim} />
          <Text style={s.chipText}>{`${due} card${due === 1 ? "" : "s"} due · `}<Text style={{ color: colors.accentStrong }}>Review</Text></Text>
        </Pressable>
      ) : null}
      {context ? <Text style={[type.small, { flex: 1 }]} numberOfLines={1}>{context}</Text> : null}
    </View>
  );
}

const s = themed(() => StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: space(2), marginBottom: space(2), paddingHorizontal: space(1) },
  chip: { flexDirection: "row", alignItems: "center", gap: 5, height: 28, paddingHorizontal: 10, borderRadius: radius.full, backgroundColor: colors.hover },
  chipText: { color: colors.textDim, fontSize: 13, fontWeight: "500" },
}));
