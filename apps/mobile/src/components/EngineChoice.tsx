// HANDOFF B9: when both Claude Code and Codex are connected and no default is saved, ask once.
import { useState } from "react";
import { Text, View } from "react-native";
import { hermes } from "@/lib/hermes";
import { refreshEngine, setState, useStore } from "@/lib/store";
import { space, type } from "@/theme";
import { Button, Card, IconTile } from "./ui";

export function EngineChoice() {
  const needs = useStore((s) => !!s.engine?.needsChoice && !s.settings?.codingDefaultEngine);
  const [busy, setBusy] = useState<string | null>(null);
  if (!needs) return null;
  const choose = async (engine: "claude_code" | "codex") => {
    setBusy(engine);
    try {
      const s = await hermes.updateSettings({ codingDefaultEngine: engine });
      setState({ settings: s });
      await refreshEngine();
    } finally { setBusy(null); }
  };
  return (
    <Card style={{ marginTop: space(3) }} testID="engine-choice">
      <View style={{ flexDirection: "row", alignItems: "center", gap: space(3), marginBottom: space(3) }}>
        <IconTile icon="code-slash" />
        <Text style={[type.heading, { flex: 1 }]}>Default for coding</Text>
      </View>
      <Text style={[type.small, { marginBottom: space(4) }]}>Claude Code and Codex are both connected. Which should be your default for coding? You can change it in Settings.</Text>
      <View style={{ flexDirection: "row", gap: space(2) }}>
        <Button title="Claude Code" kind="secondary" size="md" style={{ flex: 1 }} busy={busy === "claude_code"} onPress={() => void choose("claude_code")} testID="engine-choose-claude_code" />
        <Button title="Codex" kind="secondary" size="md" style={{ flex: 1 }} busy={busy === "codex"} onPress={() => void choose("codex")} testID="engine-choose-codex" />
      </View>
    </Card>
  );
}
