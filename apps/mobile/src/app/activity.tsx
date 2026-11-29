// Settings → What Vixi touched today: the apps and sites Vixi used, the files it read or changed, the actions you
// approved, and one-tap switches to take access away. Built from your chats and approval answers, on this phone.
import type { Connection } from "@hermes/client";
import { Ionicons } from "@expo/vector-icons";
import { useCallback, useEffect, useState } from "react";
import { Alert, Platform, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ScreenHeader } from "@/components/ScreenHeader";
import { Button, Card, Empty, PageTitle, Pill, Row, SectionTitle, SkeletonRows, useScrolled, type IconName } from "@/components/ui";
import { hermes } from "@/lib/hermes";
import { refreshConnections, refreshMe, setState, useStore } from "@/lib/store";
import type { AppUse, TodaySummary } from "@/lib/trust/activity";
import { loadToday } from "@/lib/trust/loadToday";
import { clearApprovalLog } from "@/lib/trust/outboxStore";
import { colors, space, themed, type } from "@/theme";
import { sanitizeServerCopy } from "@/lib/policy";

const kindIcon = (a: AppUse): IconName => (a.ownBrowser ? "browsers-outline" : a.kind === "computer" ? "laptop-outline" : a.kind === "site" ? "globe-outline" : a.kind === "tuti" ? "sparkles-outline" : "apps-outline");
const choiceLabel = { approved: "Approved once", session: "Approved for this chat", always: "Always allowed", denied: "Denied" } as const;
const choiceTone = { approved: "ok", session: "ok", always: "warn", denied: "dim" } as const;

export default function ActivityScreen() {
  const insets = useSafeAreaInsets();
  const { scrolled, scrollProps } = useScrolled();
  const settings = useStore((s) => s.settings);
  const [data, setData] = useState<TodaySummary | null>(null);
  const [failed, setFailed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try { setData(await loadToday()); setFailed(false); } catch { setFailed(true); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const confirm = (title: string, message: string, action: string, go: () => Promise<void>) => {
    const run = async () => { setBusy(action); try { await go(); await load(); } catch (e) { Alert.alert("Couldn't do that", e instanceof Error ? sanitizeServerCopy(e.message, Platform.OS) : String(e)); } finally { setBusy(null); } };
    if (Platform.OS === "web") { void run(); return; }
    Alert.alert(title, message, [{ text: "Cancel", style: "cancel" }, { text: action, style: "destructive", onPress: () => void run() }]);
  };
  const disconnect = (id: string, name: string) => confirm(`Disconnect ${name}?`, `Vixi stops being able to use ${name} right away. You can connect it again any time.`, "Disconnect", async () => {
    await hermes.disconnect(id);
    setState((s) => ({ connections: (s.connections ?? []).map((c): Connection => (c.id === id ? { ...c, state: "not_connected", account: null } : c)) }));
    void refreshConnections();
  });
  const askEveryTime = () => confirm("Ask before every action?", "Vixi will check with you before running commands and changing files. Anything you set to \"Always allow\" stops applying.", "Ask every time", async () => {
    setState({ settings: settings ? { ...settings, reviewMode: "manual" } : settings });
    try { setState({ settings: await hermes.updateSettings({ reviewMode: "manual" }) }); await hermes.refreshInstanceSettings().catch(() => undefined); }
    catch (e) { void refreshMe(); throw e; }
  });
  const clearLog = () => confirm("Clear this record?", "Removes the list of approvals kept on this phone. It doesn't change what Vixi is allowed to do.", "Clear", async () => { await clearApprovalLog(); });

  const connectionName = (a: AppUse) => a.label;
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <ScreenHeader largeTitle title={"What Vixi touched today"} scrolled={scrolled} />
      <ScrollView {...scrollProps} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" contentContainerStyle={{ paddingHorizontal: space(4), paddingBottom: insets.bottom + space(12) }}
        refreshControl={<RefreshControl tintColor={colors.textDim} refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }} />}>
        <PageTitle title="What Vixi touched today" lead="From your chats since midnight and the approvals you answered on this phone." />
        {!data && !failed ? <View style={{ marginTop: space(6), gap: space(8) }} testID="activity-loading"><SkeletonRows n={3} /><SkeletonRows n={2} /></View> : null}
        {failed && !data ? (
          <View testID="activity-error">
            <Empty icon="cloud-offline-outline" title="Couldn't load today's activity." body="Check your connection and try again."
              action={<Button title="Try again" kind="secondary" size="md" onPress={() => void load()} />} />
          </View>
        ) : null}
        {data ? (
          <>
            <Card style={{ marginTop: space(4) }} testID="activity-headline">
              <Text style={type.heading}>{data.headline}</Text>
            </Card>

            <SectionTitle>Apps and sites</SectionTitle>
            <View testID="activity-apps">
              {data.apps.length ? (
                <Card>
                  {data.apps.map((a) => (
                    <Row key={a.id} icon={kindIcon(a)} title={a.label} subtitle={`${a.verbs.slice(0, 2).join(", ")}${a.count > 1 ? ` · ${a.count} times` : ""}`}
                      right={a.connectionId ? <Button title="Disconnect" kind="danger" size="sm" busy={busy === "Disconnect"} onPress={() => disconnect(a.connectionId!, connectionName(a))} testID={`activity-disconnect-${a.connectionId}`} /> : undefined} />
                  ))}
                </Card>
              ) : <Text style={styles.none}>Nothing used today.</Text>}
            </View>

            <SectionTitle>Files</SectionTitle>
            <View testID="activity-files">
              {data.filesRead.length || data.filesChanged.length ? (
                <Card>
                  {data.filesRead.map((f) => <Row key={`r-${f.name}`} icon="document-text-outline" title={f.name} value="Read" />)}
                  {data.filesChanged.map((f) => <Row key={`c-${f.name}`} icon="create-outline" title={f.name} subtitle="Changed or created" />)}
                </Card>
              ) : <Text style={styles.none}>No files read or changed today.</Text>}
            </View>

            <SectionTitle right={data.approvals.length ? <Button title="Clear" kind="ghost" size="sm" onPress={clearLog} /> : undefined}>Actions you approved</SectionTitle>
            <View testID="activity-approvals">
              {data.approvals.length ? (
                <Card>
                  {data.approvals.map((a) => (
                    <Row key={a.id} icon={a.choice === "denied" ? "close-circle-outline" : "checkmark-circle-outline"} title={a.summary}
                      subtitle={new Date(a.ts).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })} right={<Pill label={choiceLabel[a.choice]} tone={choiceTone[a.choice]} />} />
                  ))}
                </Card>
              ) : <Text style={styles.none}>You haven't been asked to approve anything today.</Text>}
              {data.alwaysCount || (settings && settings.reviewMode !== "manual") ? (
                <Card style={{ marginTop: space(3) }}>
                  <Text style={type.small}>{data.alwaysCount ? `${data.alwaysCount} of these let Vixi act without asking again.` : "Vixi is set to act without asking in some cases."}</Text>
                  <View style={styles.foot}>
                    <Button title="Ask me before every action" kind="secondary" size="md" icon="hand-left-outline" busy={busy === "Ask every time"} onPress={askEveryTime} testID="activity-ask-every-time" />
                  </View>
                </Card>
              ) : null}
            </View>

            <SectionTitle>Access Vixi has right now</SectionTitle>
            <View testID="activity-access">
              {data.access.length ? (
                <Card>
                  {data.access.map((a) => (
                    <Row key={a.connectionId} icon="link-outline" title={a.name} subtitle={`${a.account ?? "Connected"}${a.usedToday ? " · used today" : " · not used today"}`}
                      right={<Button title="Disconnect" kind="danger" size="sm" onPress={() => disconnect(a.connectionId, a.name)} testID={`access-disconnect-${a.connectionId}`} />} />
                  ))}
                </Card>
              ) : <Text style={styles.none}>No apps connected.</Text>}
              <Text style={[styles.none, { marginTop: space(2) }]}>Computers, browsers and phones that can run tasks are under Devices in Settings. Revoke one there and it loses access within seconds.</Text>
            </View>

            <View style={styles.note}>
              <Ionicons name="laptop-outline" size={14} color={colors.textDim} style={{ marginTop: 2 }} />
              <Text style={[type.small, { flex: 1 }]}>What Vixi did on your Mac is on the Vixi AI Mac app: Computer, then Activity.</Text>
            </View>
          </>
        ) : null}
      </ScrollView>
    </View>
  );
}

const styles = themed(() => StyleSheet.create({
  none: { ...type.small, paddingHorizontal: 4 },
  foot: { flexDirection: "row", justifyContent: "flex-end", marginTop: space(4) },
  note: { flexDirection: "row", gap: space(2), alignItems: "flex-start", marginTop: space(8), paddingHorizontal: 4 },
}));
