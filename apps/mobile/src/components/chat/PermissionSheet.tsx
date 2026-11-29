// Approval mode: the composer chip (shield + word) and its sheet, for THIS chat (Ask / Smart / Auto, a per-chat override on the
// instance). With no override the chat follows the default, which only Settings › Approvals changes; same model as web.
import { Ionicons } from "@expo/vector-icons";
import type { ApprovalState, ReviewMode, SessionApprovalMode } from "@hermes/client";
import { FLOORS_NOTE, REVIEW_MODES, reviewModeInfo } from "@hermes/protocol";
import { useRouter } from "expo-router";
import { StyleSheet, Text, View } from "react-native";
import Animated, { FadeIn } from "react-native-reanimated";
import { DURATION, motion } from "@/lib/motion";
import { chipLabel, modeName } from "@/lib/approvals";
import { colors, font, radius, size, space, themed, weight } from "@/theme";
import { Chip, MenuLabel, MenuNote, Press, Segmented, Sheet, type IconName } from "../ui";

export function PermissionPill({ state, busy, onPress, open }: { state: ApprovalState; busy?: boolean; onPress: () => void; open?: boolean }) {
  const auto = state.effective === "auto";
  // The shield and the mode's word; Auto's shield is amber (the one place amber means "Vixi will not ask").
  return (
    <Chip onPress={onPress} testID="approval-mode" textTestID={`approval-mode-${state.effective}`} accessibilityLabel={`Approvals: ${chipLabel(state)}`} label={chipLabel(state)} busy={busy} caret open={open} maxWidth={150}
      leading={<Ionicons name={auto ? "shield-half-outline" : "shield-checkmark-outline"} size={16} color={auto ? colors.warning : colors.textDim} />} />
  );
}

const MODE_ICON: Record<ReviewMode, IconName> = { manual: "shield-outline", smart: "shield-checkmark-outline", auto: "shield-half-outline" };
const MODES = REVIEW_MODES.map((r) => ({ value: r.value as ReviewMode, label: modeName(r.value), icon: MODE_ICON[r.value], tone: r.value === "auto" ? ("warn" as const) : undefined }));

/** This chat's mode. A pick sticks to the chat even when it equals the default; "Use default" clears it. */
export function PermissionSheet({ open, onClose, state, onChat }: {
  open: boolean; onClose: () => void; state: ApprovalState | null;
  onChat: (m: SessionApprovalMode) => void;
}) {
  const router = useRouter();
  const def = state ? modeName(state.mode) : "";
  return (
    <Sheet open={open} onClose={onClose} title="Approvals" testID="approval-menu">
      {state ? (
        <View>
          <MenuLabel>This chat</MenuLabel>
          <Segmented options={MODES} value={state.effective} onChange={(m) => { if (m !== state.sessionMode) onChat(m); }} testID="approval-mode-set" label="Approvals in this chat" />
          <Animated.Text key={state.effective} entering={motion(FadeIn.duration(DURATION.base))} style={styles.hint}>{reviewModeInfo(state.effective).description}</Animated.Text>
          <View style={styles.source} testID="approval-source">
            <Text style={styles.sourceText}>{state.sessionMode ? `Only this chat. Your default is ${def}.` : `Following your default (${def}).`}</Text>
            {state.sessionMode
              ? <Press onPress={() => onChat(null)} hitSlop={12} testID="approval-use-default"><Text style={styles.link}>Use default</Text></Press>
              : <Press onPress={() => { onClose(); router.push("/settings/approvals"); }} hitSlop={12} testID="approval-change-default"><Text style={styles.link}>Change default</Text></Press>}
          </View>
          <View style={styles.note}><Text style={styles.noteText}>{FLOORS_NOTE}</Text></View>
        </View>
      ) : <MenuNote>Approvals load when Vixi is awake.</MenuNote>}
    </Sheet>
  );
}

const styles = themed(() => StyleSheet.create({
  hint: { fontSize: size.ui, lineHeight: 20, color: colors.textDim, fontFamily: font.text, marginTop: space(3), paddingHorizontal: space(1) },
  source: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space(2), marginTop: space(2), paddingHorizontal: space(1), minHeight: 32 },
  sourceText: { flex: 1, fontSize: size.label, lineHeight: 18, color: colors.textFaint, fontFamily: font.text },
  link: { fontSize: size.label, fontWeight: weight.semibold, color: colors.accent, fontFamily: font.text },
  note: { marginTop: space(3), padding: space(3), borderRadius: radius.field, backgroundColor: colors.hover },
  noteText: { fontSize: size.label, lineHeight: 18, color: colors.textDim, fontFamily: font.text },
}));
