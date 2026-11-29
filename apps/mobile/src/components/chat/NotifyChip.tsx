// "Turn on notifications" under a reminder step (UX-CONN-12): switch push on right where the reminder was set, no trip
// to Settings. Hidden once this phone has notifications on (pushPref is live, so every chip hides together) and on web.
// When the system can no longer ask (denied before), one tap opens the app's page in the phone's Settings: the only
// way back on iOS.
import * as Notifications from "expo-notifications";
import { useEffect, useState } from "react";
import { Linking, StyleSheet, Text, View } from "react-native";
import type { ToolCall } from "@hermes/client";
import { enablePush, pushPref, pushSupported } from "@/lib/push";
import { colors, height, themed } from "@/theme";
import { Glyph } from "../Glyph";
import { CHROME_MAX_SCALE, CheckMark, hitSlopFor, Press, styles as ui } from "../ui";

/** A reminder or scheduled job that was just set (the place to offer turning notifications on). */
export function isScheduleCreate(c: ToolCall): boolean {
  if (c.name === "cronjob" || c.name === "schedule" || c.name === "automation_create") return true;
  if (c.name !== "cronjob_manage") return false;
  const act = c.args?.action;
  return act == null || act === "" || (typeof act === "string" && act.toLowerCase() === "create");
}

export function NotifyChip() {
  const on = pushPref.use();
  const [state, setState] = useState<"idle" | "busy" | "done" | "gone">("idle");
  useEffect(() => {
    if (state !== "done") return;
    const t = setTimeout(() => setState("idle"), 2000);
    return () => clearTimeout(t);
  }, [state]);
  if (!pushSupported()) return null; // web, or an iOS build without push: offering it would only end in "cannot"
  if (state === "done") {
    return (
      <View style={[ui.chip, styles.chip]} accessible accessibilityRole="text" testID="notify-chip-done">
        <CheckMark size={14} color={colors.successText} />
        <Text style={[ui.chipText, styles.text]} maxFontSizeMultiplier={CHROME_MAX_SCALE}>Notifications on</Text>
      </View>
    );
  }
  if (on || state === "gone") return null;
  const press = async () => {
    setState("busy");
    const r = await enablePush();
    if (r.ok) { setState("done"); return; }
    if (r.reason === "unavailable") { setState("gone"); return; }
    if (r.reason === "denied") {
      const perm = await Notifications.getPermissionsAsync().catch(() => null);
      if (perm && !perm.canAskAgain) void Linking.openSettings().catch(() => undefined);
    }
    setState("idle");
  };
  return (
    <Press onPress={() => void press()} disabled={state === "busy"} busy={state === "busy"} hitSlop={hitSlopFor(height.chip)} style={[ui.chip, styles.chip]}
      accessibilityLabel="Turn on notifications" testID="notify-chip">
      <Glyph name="bell" size={14} color={colors.textDim} stroke={2} />
      <Text style={[ui.chipText, styles.text]} maxFontSizeMultiplier={CHROME_MAX_SCALE}>Turn on notifications</Text>
    </Press>
  );
}

const styles = themed(() => StyleSheet.create({
  // The Chip look on the soft fill (same as the tool group's "Watch live").
  chip: { alignSelf: "flex-start", backgroundColor: colors.hover },
  text: { color: colors.text },
}));
