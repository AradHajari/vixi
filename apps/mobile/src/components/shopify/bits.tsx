// Small shared pieces for the Store Ops screens. Everything here is a thin wrapper over the app's primitives
// (@/components/ui) and the theme scales; nothing defines a look of its own.
import { useEffect, useState, type ReactNode } from "react";
import { RefreshControl, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ScreenHeader } from "@/components/ScreenHeader";
import { Dot, IconTile, PageTitle, Pill, SectionTitle as UISectionTitle, useScrolled } from "@/components/ui";
import type { Tone } from "@/lib/work";
import { colors, space, type, weight } from "@/theme";
import type { IconName } from "../work/ui";

/** Re-renders every `ms` while `active`, so countdowns stay honest without a global timer. */
export function useNow(active = true, ms = 1000): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [active, ms]);
  return now;
}

const pillTone = (tone: Tone) => (tone === "ok" || tone === "warn" || tone === "bad" ? tone : "dim");

/** State as a status badge: text always, colour only when it means something. */
export function StatusLine({ tone, text, testID, live }: { tone: Tone; icon?: IconName; text: string; testID?: string; live?: boolean }) {
  return (
    <View testID={testID} accessible accessibilityLabel={text} accessibilityLiveRegion={live ? "polite" : undefined} style={{ flexShrink: 1 }}>
      <Pill label={text} tone={pillTone(tone)} />
    </View>
  );
}

/** Status dot + text (agents). The text carries the meaning; the dot only repeats it. */
export function DotStatus({ tone, text, testID }: { tone: Tone; text: string; testID?: string }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: space(2), flexShrink: 1 }} testID={testID} accessible accessibilityLabel={text}>
      <Dot tone={tone === "ok" ? "on" : tone === "warn" ? "warn" : tone === "bad" ? "bad" : "off"} />
      <Text style={[type.ui, { fontWeight: weight.medium, flexShrink: 1 }]}>{text}</Text>
    </View>
  );
}

/** The neutral icon tile (amber / red only for caution and errors). */
export function IconBadge({ icon, tone, size = 32 }: { icon: IconName; tone?: Tone; size?: number }) {
  return <IconTile icon={icon} size={size >= 44 ? 44 : 32} color={tone === "warn" ? colors.warnText : tone === "bad" ? colors.dangerText : colors.text} />;
}

export function Hint({ children, tone, testID }: { children: ReactNode; tone?: Tone; testID?: string }) {
  return <Text testID={testID} style={[type.small, tone === "bad" ? { color: colors.dangerText } : tone === "warn" ? { color: colors.warnText } : null]}>{children}</Text>;
}

export const gap = (n: number) => ({ height: space(n) });

/** Back header + a settings-like page (large title, one-line lead, 16 px gutter) for the Store Ops screens. */
export function ShopifyScreen({ title, subtitle, children, onRefresh, testID }: { title: string; subtitle?: string | null; children: ReactNode; onRefresh?: () => Promise<unknown>; testID?: string }) {
  const insets = useSafeAreaInsets();
  const [refreshing, setRefreshing] = useState(false);
  const { scrolled, scrollProps } = useScrolled();
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }} testID={testID}>
      {/* With no history (a deep link) Back goes to Connections, as before. */}
      <ScreenHeader largeTitle title={title} scrolled={scrolled} fallback={"/connections" as "/"} />
      <ScrollView {...scrollProps} contentContainerStyle={{ paddingHorizontal: space(4), paddingBottom: insets.bottom + space(12) }} keyboardShouldPersistTaps="handled"
        refreshControl={onRefresh ? <RefreshControl tintColor={colors.textDim} refreshing={refreshing} onRefresh={async () => { setRefreshing(true); try { await onRefresh(); } finally { setRefreshing(false); } }} /> : undefined}>
        <PageTitle title={title} lead={subtitle} />
        <View style={{ height: space(4) }} />
        {children}
      </ScrollView>
    </View>
  );
}

export const SectionTitle = UISectionTitle;
