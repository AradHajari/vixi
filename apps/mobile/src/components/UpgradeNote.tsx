// One calm card for "your plan does not include this" (403 upgrade_required): the server's words and a single Upgrade button.
// Used where pairing a second computer hits the Free limit, and by the learn UpgradeCard. The button opens Plan & billing
// straight onto the Pro checkout (billing?start=pro), the same as the web app's link.
import { useRouter } from "expo-router";
import { Platform, StyleSheet, Text, View } from "react-native";
import { Button, IconTile, type IconName } from "@/components/ui";
import { sanitizeServerCopy } from "@/lib/policy";
import { isSelfHosted } from "@/lib/server";
import { useStore } from "@/lib/store";
import { borderW, colors, radius, space, type, themed } from "@/theme";

export function UpgradeNote({ message, title, icon = "lock-closed-outline", cta, start = "pro", onClose, onOpen, testID = "upgrade-note" }: {
  message: string; title?: string; icon?: IconName;
  /** Button label; by default "Try Pro free for 1 month" (first time) or "Upgrade to Pro". */
  cta?: string;
  /** Plan to open the checkout for, or null to just open Plan & billing. */
  start?: "pro" | null;
  /** Shows a "Not now" button. */
  onClose?: () => void;
  /** Runs just before Plan & billing opens. */
  onOpen?: () => void; testID?: string;
}) {
  const router = useRouter();
  const trial = useStore((s) => s.billing?.trialEligible !== false);
  const label = cta ?? (trial ? "Try Pro free for 1 month" : "Upgrade to Pro");
  return (
    <View style={styles.card} testID={testID}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: space(3) }}>
        <IconTile icon={icon} />
        <View style={{ flex: 1, minWidth: 0 }}>
          {title ? <Text style={type.heading}>{title}</Text> : null}
          <Text style={[type.small, title ? { marginTop: 1 } : null]}>{sanitizeServerCopy(message, Platform.OS)}</Text>
        </View>
      </View>
      <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: space(2), marginTop: space(4) }}>
        {onClose ? <Button title="Not now" kind="ghost" size="md" onPress={onClose} /> : null}
        {isSelfHosted() ? null : <Button title={label} size="md" testID={`${testID}-cta`}
          onPress={() => { onOpen?.(); router.push(start ? { pathname: "/billing", params: { start } } : "/billing"); }} />}
      </View>
    </View>
  );
}

const styles = themed(() => StyleSheet.create({
  card: { padding: space(4), borderRadius: radius.lg, backgroundColor: colors.surface, borderWidth: borderW, borderColor: colors.border, marginBottom: space(3) },
}));
