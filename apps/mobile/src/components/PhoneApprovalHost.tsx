// Shows on-device approvals requested by PhoneKit verbs over the hands channel (outward / money tiers).
import { useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { useStore } from "@/lib/store";
import { colors, font, radius, space, type, themed } from "@/theme";
import { HoldToApprove } from "./HoldToApprove";
import { Button, Sheet } from "./ui";

export function PhoneApprovalHost() {
  const current = useStore((s) => s.phoneApprovals[0] ?? null);
  const [left, setLeft] = useState(60);
  useEffect(() => {
    if (!current) return;
    const tick = () => setLeft(Math.max(0, Math.round((current.deadline - Date.now()) / 1000)));
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, [current]);
  if (!current) return null;
  return (
    <Sheet key={current.callId} open onClose={() => current.resolve(false)} title="Vixi wants to use your phone" testID="phone-approval"
      footer={(
        <View style={{ gap: space(2) }}>
          <HoldToApprove testID="phone-approve" prompt={current.preview} biometric={current.biometric} label={current.biometric ? "Hold + confirm to approve" : "Hold to approve"} onApproved={() => current.resolve(true)} />
          <Button title="Decline" kind="secondary" onPress={() => current.resolve(false)} testID="phone-decline" />
        </View>
      )}>
      <Text style={type.heading}>{current.preview}</Text>
      <Text style={[type.small, { marginTop: space(1) }]}>{current.summary} · <Text style={{ fontFamily: font.mono }}>{current.tool}</Text></Text>
      <View style={styles.args}>
        <Text style={[type.mono, { color: colors.textDim, lineHeight: 18 }]} numberOfLines={8}>{JSON.stringify(current.args, null, 2)}</Text>
      </View>
      <Text style={type.small}>Declines automatically in {left}s.</Text>
    </Sheet>
  );
}

const styles = themed(() => StyleSheet.create({
  args: { backgroundColor: colors.hover, borderRadius: radius.md, padding: space(3), marginVertical: space(3) },
}));
