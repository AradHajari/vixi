// Study plan: progress, the session timeline (tap to mark done), and "Add to Google Calendar".
import type { PlanItem, StudyPlan } from "@hermes/protocol";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { Alert, ScrollView, Text, View } from "react-native";
import { ErrorState, k, LearnHeader, Loading, ProgressBar, shortDate } from "@/components/learn/kit";
import { PlanTimeline } from "@/components/learn/Plan";
import { Button } from "@/components/ui";
import { edu, errorText, useEdu } from "@/lib/learn/api";
import { eduRoute } from "@/lib/learn/links";
import { parseEduLink } from "@hermes/client/edu";
import { colors, space, type } from "@/theme";

export default function PlanScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const plan = useEdu<StudyPlan>(() => edu.plan(id), [id]);
  const [busy, setBusy] = useState(false);
  const p = plan.data;
  const toggle = async (it: PlanItem) => {
    if (!p) return;
    const items = p.items.map((x) => (x.id === it.id ? { ...x, done: !x.done } : x));
    plan.setData({ ...p, items });
    try { plan.setData(await edu.updatePlan(p.id, { items })); } catch (e) { plan.setData(p); Alert.alert("Couldn't save", errorText(e)); }
  };
  const open = (it: PlanItem) => {
    const l = it.ref ? parseEduLink(it.ref) : null;
    const r = l ? eduRoute(l.kind, l.id) : null;
    if (r) router.push(r as never);
  };
  const calendar = async () => {
    if (!p) return;
    setBusy(true);
    try { const r = await edu.planToCalendar(p.id, "google"); Alert.alert("Calendar", r.message ?? `Added ${r.events} sessions.`); }
    catch (e) { Alert.alert("Couldn't add to calendar", errorText(e)); } finally { setBusy(false); }
  };
  const done = p ? p.items.filter((x) => x.done).length : 0;
  return (
    <View style={k.screen}>
      <LearnHeader title={p?.title ?? "Study plan"} subtitle={p?.examAt ? `Exam ${shortDate(p.examAt)}` : null} testID="plan-title" />
      {!p ? (plan.loading ? <Loading /> : <ErrorState message={plan.error ?? "Couldn't open this plan."} onRetry={() => void plan.reload()} />) : (
        <ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" contentContainerStyle={[k.body, { paddingTop: space(5) }]}>
          <View style={{ flexDirection: "row", justifyContent: "space-between", marginBottom: space(2) }}>
            <Text style={[type.body, { fontWeight: "500" }]}>{`${done} of ${p.items.length} sessions done`}</Text>
            <Text style={type.small}>{`${p.items.reduce((t, x) => t + x.minutes, 0)} min total`}</Text>
          </View>
          <ProgressBar value={p.items.length ? done / p.items.length : 0} height={4} style={{ marginBottom: space(6) }} />
          <PlanTimeline plan={p} onToggle={(it) => void toggle(it)} onOpen={open} />
          <Button title="Add sessions to Google Calendar" kind="secondary" busy={busy} onPress={() => void calendar()} style={{ marginTop: space(6) }} testID="plan-calendar" />
        </ScrollView>
      )}
    </View>
  );
}
