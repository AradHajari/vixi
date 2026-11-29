// Settings → School: a read-only overview for a school admin (GET /v1/edu/school; docs/education/CONTRACT.md §2.6).
// Counts, this week's usage and the school policies. Editing stays on the web.
import { Ionicons } from "@expo/vector-icons";
import { eduApi } from "@hermes/client/edu";
import type { SchoolOverview } from "@hermes/protocol";
import { useCallback, useEffect, useState } from "react";
import { RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ScreenHeader } from "@/components/ScreenHeader";
import { Button, Card, PageTitle, Pill, SectionTitle, SkeletonRows, TITLE_MAX_SCALE, useScrolled } from "@/components/ui";
import { hermes } from "@/lib/hermes";
import { countTiles, policyRows, schoolErrorText } from "@/lib/school";
import { borderW, colors, radius, space, themed, type } from "@/theme";

const edu = eduApi(hermes);

export default function SchoolScreen() {
  const insets = useSafeAreaInsets();
  const [data, setData] = useState<SchoolOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const { scrolled, scrollProps } = useScrolled();

  const load = useCallback(async () => {
    try { setData(await edu.school()); setError(null); }
    catch (e) { setError(schoolErrorText(e)); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const refresh = async () => { setRefreshing(true); await load(); setRefreshing(false); };

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <ScreenHeader largeTitle title={data?.org.name ?? "School"} scrolled={scrolled} />
      <ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" contentContainerStyle={{ paddingHorizontal: space(4), paddingBottom: insets.bottom + space(12) }} testID="school-scroll" {...scrollProps}
        refreshControl={<RefreshControl tintColor={colors.textDim} refreshing={refreshing} onRefresh={() => void refresh()} />}>
        <PageTitle title={data?.org.name ?? "School"} lead="Your school on Vixi AI: people, classes and the policies that apply to them." />
        {loading && !data ? (
          <View style={{ marginTop: space(4) }} testID="school-loading"><SkeletonRows n={4} /></View>
        ) : null}
        {error ? (
          <Card testID="school-error" style={{ marginTop: space(4) }}>
            <View style={styles.line}>
              <Ionicons name="alert-circle-outline" size={18} color={colors.dangerText} />
              <Text style={[type.body, { flex: 1 }]}>{error}</Text>
            </View>
            {!data ? <Button title="Try again" kind="secondary" size="md" style={{ marginTop: space(3), alignSelf: "flex-end" }} onPress={() => { setLoading(true); void load(); }} testID="school-retry" /> : null}
          </Card>
        ) : null}
        {data ? <Overview o={data} /> : null}
      </ScrollView>
    </View>
  );
}

function Overview({ o }: { o: SchoolOverview }) {
  return (
    <View testID="school-overview">
      <SectionTitle>At a glance</SectionTitle>
      <View style={styles.grid}>
        {countTiles(o).map((t) => (
          <View key={t.key} style={styles.tile} testID={`school-count-${t.key}`}>
            <Text style={[type.title2, { fontVariant: ["tabular-nums"] }]} maxFontSizeMultiplier={TITLE_MAX_SCALE}>{t.value}</Text>
            <Text style={type.small} numberOfLines={1}>{t.label}</Text>
          </View>
        ))}
      </View>

      <SectionTitle>Policies</SectionTitle>
      <Card style={{ paddingVertical: 0 }}>
        {policyRows(o.policy).map((r, i) => (
          <View key={r.key} style={[styles.policy, i > 0 && styles.divider]} testID={`school-policy-${r.key}`}>
            <Text style={[type.body, { flex: 1, lineHeight: 20, fontWeight: "500" }]} numberOfLines={2}>{r.label}</Text>
            <View style={[styles.line, { gap: space(2) }]}>
              {r.locked ? <Pill label="Locked" icon="lock-closed" testID={`school-lock-${r.key}`} /> : null}
              <Text style={[type.ui, { color: colors.textDim }]}>{r.value}</Text>
            </View>
          </View>
        ))}
      </Card>
      <Text style={[type.small, { marginTop: space(3), paddingHorizontal: 4 }]}>
        Locked settings apply to every class in your school. Change policies from Vixi AI on the web.
      </Text>
    </View>
  );
}

const styles = themed(() => StyleSheet.create({
  line: { flexDirection: "row", alignItems: "center", gap: space(3) },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: space(3) },
  tile: { flexBasis: "47%", flexGrow: 1, backgroundColor: colors.surface, borderRadius: radius.lg, borderWidth: borderW, borderColor: colors.border, padding: space(4), gap: 2 },
  policy: { flexDirection: "row", alignItems: "center", gap: space(3), paddingVertical: 10, minHeight: 52 },
  divider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
}));
