// The chat's context on the phone (docs/handoffs/context/DESIGN.md UX-1; the web's ContextDivider in packages/ui
// chat/message.tsx): one quiet hairline divider, its words centred, where Vixi summarized the messages above it (they stay,
// read-only), or where a chat continued from a full one starts. A tap opens it in place to what Vixi kept: a note, then
// the summary as a quiet aside behind a hairline (the thinking panel's look).
import { memo, useEffect, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import type { ContextMark } from "@/lib/turns";
import { DURATION, easeOut, REDUCED_MOTION } from "@/lib/motion";
import { tr } from "@/i18n";
import { borderW, colors, font, size, space, themed } from "@/theme";
import { Glyph } from "../Glyph";
import { Markdown } from "../Markdown";
import { tap } from "../ui";
import { fade, rise } from "./anim";

/** Same English as apps/app-assets/messages/app/en.json app.chat.context (tr() finds every locale's words by it). */
export const CONTEXT_COPY = {
  summarized: "Earlier messages summarized",
  continued: "Continued from an earlier chat",
  showSummary: "Show what Vixi kept from the earlier messages",
  hideSummary: "Hide the summary",
  note: "Vixi now works from this summary. The messages above stay here for you.",
  continuedNote: "This chat started with this summary of the earlier one.",
  fallback: "It’s shorter than usual this time.",
  summarizing: "Summarizing earlier messages…",
  full: "This chat is too long for Vixi to keep going, even after summarizing it. Continue in a new chat: it starts with a summary of this one, and this chat stays as it is.",
  continueNew: "Continue in a new chat",
} as const;

export const ContextDivider = memo(function ContextDivider({ mark }: { mark: ContextMark }) {
  const [open, setOpen] = useState(false);
  const label = tr(mark.continued ? CONTEXT_COPY.continued : CONTEXT_COPY.summarized);
  const turn = useSharedValue(0);
  useEffect(() => { turn.value = REDUCED_MOTION ? (open ? 1 : 0) : withTiming(open ? 1 : 0, { duration: DURATION.base, easing: easeOut }); }, [open, turn]);
  const chev = useAnimatedStyle(() => ({ transform: [{ rotate: `${turn.value * 90}deg` }] }));
  const line = (
    <>
      <View style={styles.rule} />
      <View style={styles.labelRow}>
        <Text style={styles.label} maxFontSizeMultiplier={1.6}>{label}</Text>
        {mark.summary ? <Animated.View style={chev}><Glyph name="chevron" size={11} color={colors.textFaint} stroke={2.2} /></Animated.View> : null}
      </View>
      <View style={styles.rule} />
    </>
  );
  return (
    <Animated.View entering={rise()} style={styles.wrap} testID="context-divider">
      {mark.summary ? (
        <Pressable onPress={() => { tap(); setOpen(!open); }} style={({ pressed }) => [styles.line, pressed && { opacity: 0.6 }]} hitSlop={6}
          accessibilityRole="button" accessibilityState={{ expanded: open }} accessibilityLabel={label}
          accessibilityHint={tr(open ? CONTEXT_COPY.hideSummary : CONTEXT_COPY.showSummary)} testID="context-divider-toggle">
          {line}
        </Pressable>
      ) : <View style={styles.line} accessible accessibilityRole="text" accessibilityLabel={label}>{line}</View>}
      {open && mark.summary ? (
        <Animated.View entering={fade(DURATION.base)} style={styles.body} testID="context-summary">
          <Text style={styles.note}>{tr(mark.continued ? CONTEXT_COPY.continuedNote : CONTEXT_COPY.note)}{mark.fallback ? ` ${tr(CONTEXT_COPY.fallback)}` : ""}</Text>
          <ScrollView style={styles.summary} nestedScrollEnabled>
            <Markdown text={mark.summary} />
          </ScrollView>
        </Animated.View>
      ) : null}
    </Animated.View>
  );
});

const styles = themed(() => StyleSheet.create({
  wrap: { marginTop: space(4), marginBottom: space(1) },
  // 44 pt tap target, words centred between two hairlines
  line: { flexDirection: "row", alignItems: "center", gap: space(3), minHeight: 44 },
  rule: { flex: 1, minWidth: 24, height: borderW, backgroundColor: colors.border },
  labelRow: { flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 1 },
  label: { flexShrink: 1, textAlign: "center", color: colors.textFaint, fontFamily: font.text, fontSize: size.label, lineHeight: 18 },
  body: { gap: space(2), paddingTop: space(1), paddingBottom: space(1) },
  note: { alignSelf: "center", maxWidth: "86%", textAlign: "center", color: colors.textFaint, fontFamily: font.text, fontSize: size.label, lineHeight: 18 },
  summary: { maxHeight: 320, marginLeft: 7, paddingLeft: space(4), borderLeftWidth: 2, borderLeftColor: colors.border },
}));
