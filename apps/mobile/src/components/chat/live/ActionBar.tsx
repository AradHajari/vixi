// A live card's footer: quiet actions first, the one primary last (on the right), all `Button size="md"`. Destructive
// or outward actions are hold-to-confirm (the existing HoldToApprove, compact). Disabled while the card waits; the
// pressed one spins.
import type { UiAction } from "@hermes/protocol";
import { StyleSheet, View } from "react-native";
import { space, themed } from "@/theme";
import { HoldToApprove } from "../../HoldToApprove";
import { Button } from "../../ui";
import { useCard } from "./scope";
import { lt } from "./strings";

export function ActionBar({ actions }: { actions: UiAction[] }) {
  const { act, locked, pressed } = useCard();
  const strong = actions.filter((a) => a.style === "primary" || a.style === "destructive" || a.hold);
  const quiet = actions.filter((a) => !strong.includes(a));
  // Left to right: ghost, secondary / danger, then the primary (or the hold) at the right edge.
  const rank = (a: UiAction) => (a.hold ? 3 : a.style === "primary" ? 2 : 1);
  const ordered = [...strong].sort((x, y) => rank(x) - rank(y));
  return (
    <View style={styles.actions} testID="live-actions">
      {quiet.map((a) => (
        <Button key={a.id} title={a.label} kind="ghost" size="md" onPress={() => { act(a); }} disabled={locked || a.disabled} busy={pressed === a.id} testID={`live-action-${a.id}`} />
      ))}
      {ordered.map((a) => a.hold ? (
        <HoldToApprove key={a.id} compact label={a.label} prompt={a.consent ?? a.label} biometric={false} phaseLabels={{ busy: lt("waiting"), done: lt("done") }} disabled={locked || a.disabled}
          onApproved={() => { const r = act(a); if (r !== true) throw new Error(r); }} testID={`live-action-${a.id}`} />
      ) : (
        <Button key={a.id} title={a.label} kind={a.style === "primary" ? "primary" : a.style === "destructive" ? "danger" : "secondary"} size="md" onPress={() => { act(a); }}
          disabled={locked || a.disabled} busy={pressed === a.id} testID={`live-action-${a.id}`} />
      ))}
    </View>
  );
}

const styles = themed(() => StyleSheet.create({
  actions: { marginTop: space(4), flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", alignItems: "center", gap: space(2) },
}));
