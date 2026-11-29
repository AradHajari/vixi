import { useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { RefreshControl, ScrollView } from "react-native";
import { TeammateRow } from "@/components/work/TeammateRow";
import { Card, EmptyState, Header, Loading, Screen } from "@/components/work/ui";
import { PageTitle, useScrolled } from "@/components/ui";
import { canGiveTask } from "@/lib/work";
import { refreshAgents, useWork } from "@/lib/workStore";
import { colors, space } from "@/theme";

export default function Teammates() {
  const router = useRouter();
  const agents = useWork((w) => w.agents);
  const org = useWork((w) => w.org);
  const [refreshing, setRefreshing] = useState(false);
  const { scrolled, scrollProps } = useScrolled();
  useEffect(() => { void refreshAgents(); }, []);
  const list = (agents ?? []).filter((a) => a.stage !== "retired");
  return (
    <Screen testID="work-teammates">
      <Header back title="Teammates" scrolled={scrolled} />
      <ScrollView {...scrollProps} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" contentContainerStyle={{ paddingHorizontal: space(4), paddingBottom: space(16) }}
        refreshControl={<RefreshControl tintColor={colors.textDim} refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await refreshAgents(); setRefreshing(false); }} />}>
        <PageTitle title="Teammates" lead="AI teammates in your organization" />
        {agents === null ? <Loading n={4} /> : list.length === 0 ? (
          <EmptyState icon="people-outline" title="No teammates yet" body="Admins add AI teammates on the web." />
        ) : (
          <Card style={{ paddingVertical: 0, marginTop: space(4) }}>
            {list.map((a, i) => <TeammateRow key={a.id} a={a} first={i === 0} onPress={() => router.push(`/work/teammates/${a.id}`)}
              onTask={canGiveTask(org, a) ? () => router.push(`/work/teammates/${a.id}?task=1`) : undefined} />)}
          </Card>
        )}
      </ScrollView>
    </Screen>
  );
}
