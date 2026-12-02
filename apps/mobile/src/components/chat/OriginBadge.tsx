// Where a chat runs (cross-device sessions): "Vixi cloud" or the paired computer's name with an online dot, plus a
// live marker while a run is going (on any device). Used by the chat list rows and the chat header.
import { Ionicons } from "@expo/vector-icons";
import type { Session } from "@hermes/client";
import { StyleSheet, Text, useWindowDimensions, View } from "react-native";
import Animated, { FadeIn, FadeOut } from "react-native-reanimated";
import { isRunning, originLabel, originOf, runStateOf, type SessionOrigin } from "@/lib/liveSessions";
import { DURATION, motion } from "@/lib/motion";
import { tr, trf } from "@/i18n";
import { colors, font, radius, size, space, themed, weight } from "@/theme";
import { CHROME_MAX_SCALE, Dot, Press } from "../ui";

const osIcon = (o: SessionOrigin) => (o.kind === "cloud" ? "cloud-outline" : o.os === "ios" || o.os === "android" ? "phone-portrait-outline" : o.os === "macos" ? "laptop-outline" : "desktop-outline");

/** Small inline badge: origin icon + name (+ online dot for computers), and "Running" / "Needs approval" while live. */
export function OriginBadge({ session, compact, testID, usedNode, liveOnly, removed }: {
  session: Session | null | undefined; compact?: boolean; testID?: string; usedNode?: string | null;
  /** Only the live marker: the chat header's device chip already names the computer. */
  liveOnly?: boolean;
  /** The chat's computer was removed from the account (S4): its name reads "(removed)", with no online dot. */
  removed?: boolean;
}) {
  const base = liveOnly ? null : originOf(session);
  // A cloud chat whose agent drove one of the user's computers reads as that computer (UX-DEV-6f).
  const o: SessionOrigin | null = liveOnly ? null : usedNode && (!base || base.kind === "cloud") ? { kind: "node", deviceId: null, name: usedNode, os: "macos" } : base;
  const live = isRunning(session);
  if (!o && !live) return null;
  const waiting = runStateOf(session) === "waiting_for_approval";
  const gone = !!removed && o?.kind === "node" && !usedNode;
  return (
    <View style={styles.row} testID={gone ? `${testID ?? "origin"}-removed` : testID} accessible accessibilityLabel={[o ? (gone ? trf("Ran on {name}, which was removed from your devices", { name: o.name }) : `Runs on ${originLabel(o)}`) : null, live ? (waiting ? "Needs approval" : "Running now") : null].filter(Boolean).join(", ")}>
      {o ? (
        <View style={styles.origin}>
          <Ionicons name={osIcon(o)} size={12} color={colors.textDim} />
          <Text style={styles.text} numberOfLines={1} maxFontSizeMultiplier={CHROME_MAX_SCALE}>{gone ? trf("{name} (removed)", { name: o.name }) : o.name}</Text>
          {o.kind === "node" && !usedNode && !gone ? <Dot tone={o.online === false ? "off" : "on"} size={6} /> : null}
        </View>
      ) : null}
      {live ? (
        <Animated.View entering={motion(FadeIn.duration(DURATION.base))} exiting={motion(FadeOut.duration(DURATION.fast))} style={[styles.live, compact && styles.liveCompact, waiting && { backgroundColor: colors.warnSoft }]}>
          <Dot tone={waiting ? "warn" : "accent"} size={6} />
          {compact ? null : <Text style={[styles.liveText, waiting && { color: colors.warnText }]} maxFontSizeMultiplier={CHROME_MAX_SCALE}>{waiting ? "Needs approval" : "Running"}</Text>}
        </Animated.View>
      ) : null}
    </View>
  );
}

/**
 * The chat's computer was removed (S4): a quiet bar above the composer says Vixi can't use it here anymore, with one tap
 * to choose another. Nothing else changes: the chat and its history stay, and replies run as usual.
 */
export function RemovedDeviceBar({ name, onChoose }: { name: string | null; onChoose: () => void }) {
  // A phone stacks the words over the button so neither is squeezed (a long name, a large text size, a narrow phone);
  // a tablet or a wide window keeps them on one line.
  const wide = useWindowDimensions().width >= 600;
  if (name === null) return null;
  return (
    <Animated.View entering={motion(FadeIn.duration(DURATION.base))} exiting={motion(FadeOut.duration(DURATION.fast))} style={[styles.bar, wide ? styles.removedWide : styles.removedStacked]} testID="removed-device-bar" accessibilityLiveRegion="polite">
      <View style={[styles.removedLine, wide && styles.removedLineWide]}>
        <Ionicons name="laptop-outline" size={16} color={colors.textDim} style={styles.removedIcon} />
        <Text style={styles.barText}>{trf("{name} was removed from your devices, so Vixi can't use it in this chat anymore.", { name: name || tr("Computer") })}</Text>
      </View>
      <Press onPress={onChoose} hitSlop={8} style={[styles.choose, !wide && styles.chooseStacked]} testID="removed-device-choose" accessibilityLabel={tr("Choose a computer")}>
        <Text style={styles.chooseText} numberOfLines={1} maxFontSizeMultiplier={CHROME_MAX_SCALE}>{tr("Choose a computer")}</Text>
      </Press>
    </Animated.View>
  );
}

/** Slim bar above the composer only while the link to Vixi is down during a run started elsewhere (what is shown may be
 *  behind). No "Running on <device>" bar otherwise: the header and the composer's stop button already say it. */
export function RunningOnBar({ name, reconnecting }: { name: string | null; reconnecting?: boolean }) {
  if (!name || !reconnecting) return null;
  return (
    <Animated.View entering={motion(FadeIn.duration(DURATION.base))} exiting={motion(FadeOut.duration(DURATION.fast))} style={[styles.bar, reconnecting && { backgroundColor: colors.warnSoft }]} testID={reconnecting ? "running-on-bar-reconnecting" : "running-on-bar"} accessibilityLiveRegion="polite">
      <Dot tone={reconnecting ? "warn" : "accent"} size={6} />
      <Text style={styles.barText} numberOfLines={2}>{reconnecting ? `Reconnecting. ${name} keeps working, and this view catches up when the connection is back.` : `Running on ${name}. You can watch, approve or stop it here.`}</Text>
    </Animated.View>
  );
}

const styles = themed(() => StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: space(2), flexShrink: 1, minWidth: 0 },
  origin: { flexDirection: "row", alignItems: "center", gap: space(1), flexShrink: 1, minWidth: 0 },
  // The badge look (22 high, fully round): neutral while running, amber only when it needs you.
  live: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: space(2), minHeight: 22, borderRadius: radius.full, backgroundColor: colors.hover },
  liveCompact: { paddingHorizontal: 0, minHeight: 0, backgroundColor: "transparent" },
  liveText: { fontSize: size.caption, fontWeight: weight.medium, color: colors.textDim, fontFamily: font.text },
  text: { fontSize: size.caption, color: colors.textDim, fontFamily: font.text, flexShrink: 1 },
  bar: { flexDirection: "row", alignItems: "center", gap: space(2), marginHorizontal: space(3), marginBottom: space(2), paddingHorizontal: space(3), paddingVertical: space(2), minHeight: 36, borderRadius: radius.md, backgroundColor: colors.hover },
  barText: { flex: 1, fontSize: size.label, lineHeight: 18, color: colors.textDim, fontFamily: font.text },
  // Stacked (phones): words on top, the button under them at the words' left edge (16 icon + space(2) gap).
  removedStacked: { flexDirection: "column", alignItems: "stretch", gap: space(2) },
  removedWide: { alignItems: "center", gap: space(3) },
  removedLine: { flexDirection: "row", alignItems: "flex-start", gap: space(2), minWidth: 0 },
  removedLineWide: { flex: 1 },
  removedIcon: { marginTop: 1 },
  chooseStacked: { alignSelf: "flex-start", marginLeft: 16 + space(2) },
  choose: { paddingHorizontal: space(3), minHeight: 32, borderRadius: radius.full, alignItems: "center", justifyContent: "center", backgroundColor: colors.surface },
  chooseText: { fontSize: size.label, fontWeight: weight.semibold, color: colors.text, fontFamily: font.text },
}));
