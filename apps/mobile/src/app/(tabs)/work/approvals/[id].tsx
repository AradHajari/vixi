// One approval, the target of push / deep links: tavix://work/approvals/:id.
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { ScrollView } from "react-native";
import { ApprovalCard } from "@/components/work/ApprovalCard";
import { Btn, EmptyState, Header, Loading, Screen } from "@/components/work/ui";
import { space } from "@/theme";
import type { Approval } from "@/lib/work";
import { getWork, useWork, work } from "@/lib/workStore";

export default function ApprovalScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const cached = useWork((w) => w.approvals?.find((a) => a.id === id) ?? null);
  const [a, setA] = useState<Approval | null | undefined>(cached ?? undefined);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (!id) return;
    let live = true;
    work.approval(id).then((x) => { if (live) setA(x ?? getWork().approvals?.find((y) => y.id === id) ?? null); })
      .catch((e) => { if (live) { setErr(e instanceof Error ? e.message : String(e)); setA((v) => v ?? null); } });
    return () => { live = false; };
  }, [id]);
  return (
    <Screen testID="work-approval">
      <Header back title="Approval" largeTitle={false} />
      <ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" contentContainerStyle={{ padding: space(4), paddingBottom: space(16) }}>
        {a === undefined ? <Loading n={3} /> : a === null ? (
          <EmptyState icon="file-tray-outline" title="This approval isn't here" body={err ?? "It may have been decided already, or it expired."}
            action={<Btn title="See all approvals" kind="secondary" onPress={() => router.replace("/work/approvals")} />} />
        ) : <ApprovalCard a={a} />}
      </ScrollView>
    </Screen>
  );
}
