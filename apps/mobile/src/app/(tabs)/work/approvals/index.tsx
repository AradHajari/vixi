// Approvals inbox: everything waiting for you, highest risk first. Polled every 20 s while open (no push yet).
import { useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { RefreshControl, ScrollView, View } from "react-native";
import { ApprovalCard } from "@/components/work/ApprovalCard";
import { EmptyState, Header, Loading, Screen } from "@/components/work/ui";
import { PageTitle, Stagger, useScrolled } from "@/components/ui";
import { refreshApprovals, useWork } from "@/lib/workStore";
import { colors, space } from "@/theme";

export default function Approvals() {
  const router = useRouter();
  const approvals = useWork((w) => w.approvals);
  const [refreshing, setRefreshing] = useState(false);
  const { scrolled, scrollProps } = useScrolled();
  useEffect(() => { void refreshApprovals(); }, []);
  const pending = [...(approvals ?? [])].filter((a) => a.status !== "expired")
    .sort((a, b) => Number(b.tainted) - Number(a.tainted) || b.risk.score - a.risk.score || Date.parse(a.createdAt) - Date.parse(b.createdAt));
  const waiting = pending.filter((a) => a.status === "pending").length;
  return (
    <Screen testID="work-approvals">
      <Header back title="Approvals" scrolled={scrolled} />
      <ScrollView {...scrollProps} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" contentContainerStyle={{ paddingHorizontal: space(4), paddingBottom: space(16) }}
        refreshControl={<RefreshControl tintColor={colors.textDim} refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await refreshApprovals(); setRefreshing(false); }} />}>
        <PageTitle title="Approvals" lead={waiting ? `${waiting} waiting for you` : null} />
        {approvals === null ? <View style={{ marginTop: space(4) }}><Loading n={3} /></View> : pending.length === 0 ? (
          <EmptyState icon="checkmark-done-circle-outline" title="All clear" body="When Vixi or a teammate needs your OK, it shows up here." />
        ) : (
          <View style={{ gap: space(3), marginTop: space(4) }}>
            {pending.map((a, i) => <Stagger key={a.id} i={i}><ApprovalCard a={a} onOpen={() => router.push(`/work/approvals/${a.id}`)} /></Stagger>)}
          </View>
        )}
      </ScrollView>
    </Screen>
  );
}
