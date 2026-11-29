// Model: the composer pill and its sheet for THIS chat (Default = medium thinking, Best = highest, Fast = low). The pill
// names the pick (Default reads "Default"); a pick sticks
// to the chat on every device. Same contract as web (packages/ui model-menu.tsx); never shows model ids.
import { isSelfHosted } from "@/lib/server";
import { Ionicons } from "@expo/vector-icons";
import type { ModelChoiceState, ModelTier, SessionModelTier } from "@hermes/protocol";
import { useRouter } from "expo-router";
import { StyleSheet, Text, View } from "react-native";
import { trf } from "@/i18n";
import { thinkingPref } from "@/lib/thinkingPref";
import { colors, font, size, space, themed } from "@/theme";
import { Chip, MenuLabel, MenuNote, MenuSeparator, Sheet, SheetOption, Toggle } from "../ui";

const NAMES: Record<ModelTier, string> = { smart: "Best", fast: "Fast" };
const DESCRIPTIONS: Record<ModelTier, string> = {
  smart: "Thinks the most: the deepest answers for writing, code and hard questions.",
  fast: "Thinks a little: the quickest answers.",
};
export const tierName = (t: ModelTier | null) => (t ? NAMES[t] : "Default");

export function ModelPill({ state, busy, onPress, open }: { state: ModelChoiceState; busy?: boolean; onPress: () => void; open?: boolean }) {
  const name = tierName(state.choice);
  const thinkOn = thinkingPref.use();
  return <Chip onPress={onPress} testID="model-choice" textTestID={`model-choice-${state.choice ?? "default"}`} accessibilityLabel={trf("Model in this chat: {tier}", { tier: name })} label={name} busy={busy} caret open={open} maxWidth={130}
    leading={<Ionicons name={thinkOn ? "sparkles" : "sparkles-outline"} size={16} color={thinkOn ? colors.accent : colors.textDim} />} />;
}

export function ModelSheet({ open, onClose, state, onChoice }: {
  open: boolean; onClose: () => void; state: ModelChoiceState | null; onChoice: (t: SessionModelTier) => void;
}) {
  const router = useRouter();
  const thinkOn = thinkingPref.use();
  const pick = (t: SessionModelTier) => { onClose(); if (state && t !== state.choice) onChoice(t); };
  return (
    <Sheet open={open} onClose={onClose} title="Model" testID="model-menu">
      {state ? (
        <View>
          <MenuLabel>This chat</MenuLabel>
          <SheetOption label="Default" selected={state.choice === null} onPress={() => pick(null)} testID="model-default"
            description="Thinks a medium amount: careful, balanced answers." />
          {state.tiers.filter((x) => x.available || !isSelfHosted()).map(({ id, available }) => (
            <SheetOption key={id} label={NAMES[id]} testID={`model-${id}`}
              selected={available ? state.choice === id : undefined}
              description={available ? DESCRIPTIONS[id] : "Included in paid plans. See plans"}
              onPress={() => (available ? pick(id) : (onClose(), router.push("/billing")))} />
          ))}
          <MenuNote>Switching keeps this chat's history.</MenuNote>
          <MenuSeparator />
        </View>
      ) : null}
      {/* "Think longer" lives in the model menu, as on the web. */}
      <View style={styles.think}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={styles.thinkTitle}>Think longer</Text>
          <Text style={styles.thinkHint}>{thinkOn ? "On: more careful answers, a little slower." : "Off: faster. Turn on for more careful answers."}</Text>
        </View>
        <Toggle value={thinkOn} onValueChange={(v) => thinkingPref.set(v)} label="Think longer" testID="model-thinking" />
      </View>
    </Sheet>
  );
}

const styles = themed(() => StyleSheet.create({
  think: { flexDirection: "row", alignItems: "center", gap: space(3), paddingHorizontal: 12, paddingVertical: 10, minHeight: 52 },
  thinkTitle: { fontSize: size.input, lineHeight: 22, color: colors.text, fontFamily: font.text },
  thinkHint: { fontSize: size.label, lineHeight: 18, color: colors.textDim, fontFamily: font.text, marginTop: 1 },
}));
