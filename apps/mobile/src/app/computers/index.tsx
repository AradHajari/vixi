// Computers (control room): each paired computer's state in plain words, Mac permissions, a remote emergency stop,
// "Run on my Mac", and pairing a new Mac by scanning the QR code its Vixi AI app shows. Actions waiting for you appear
// here and in the Inbox (NodeApprovalHost). Resuming after a stop is done on the Mac, never from here.
import { Ionicons } from "@expo/vector-icons";
import { canEmergencyStop, canRunTask, controlState, hasControl, macTaskPrompt, platformName, type ControlState } from "@hermes/client";
import type { ComputerNode } from "@hermes/protocol";
import { useRouter } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { Alert, AppState, Platform, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import Animated, { LinearTransition } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ScreenHeader } from "@/components/ScreenHeader";
import { Button, Card, Dot, Empty, Field, IconTile, PageTitle, Pill, SectionTitle, SkeletonRows, Stagger, useScrolled } from "@/components/ui";
import { UpgradeNote } from "@/components/UpgradeNote";
import { ownComputers, pairLimitMessage } from "@/lib/computers";
import { agoPhrase } from "@/lib/format";
import { hermes } from "@/lib/hermes";
import { motion } from "@/lib/motion";
import { refreshComputers, reviewNodeApproval, refreshNodeApprovals, useStore } from "@/lib/store";
import { colors, font, radius, size, space, themed, type, weight } from "@/theme";
import { sanitizeServerCopy } from "@/lib/policy";

const TONE: Record<ControlState["tone"], "ok" | "warn" | "bad" | "dim"> = { ok: "ok", warn: "warn", bad: "bad", idle: "dim" };

export default function Computers() {
  const insets = useSafeAreaInsets();
  const { scrolled, scrollProps } = useScrolled();
  const router = useRouter();
  const nodes = useStore((s) => s.computers);
  const plan = useStore((s) => s.billing?.plan);
  const [refreshing, setRefreshing] = useState(false);
  const load = useCallback(async () => { await Promise.all([refreshComputers(), refreshNodeApprovals()]); }, []);
  useEffect(() => {
    void load();
    // Online/offline and approvals arrive as socket events (device.presence, node_approval); this slow read only catches
    // a Mac's permission/control state, which has no event. Never while the app is in the background.
    const t = setInterval(() => { if (AppState.currentState === "active") void load(); }, 30_000);
    return () => clearInterval(t);
  }, [load]);
  const computers = ownComputers(nodes);
  const limit = pairLimitMessage(plan, nodes);

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <ScreenHeader largeTitle title={"Computers"} scrolled={scrolled} fallback="/settings" />
      <ScrollView {...scrollProps} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
        contentContainerStyle={{ paddingHorizontal: space(4), paddingBottom: insets.bottom + space(12) }}
        refreshControl={<RefreshControl tintColor={colors.textDim} refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }} />}
      >
        <PageTitle title="Computers" lead="Your Mac or PC: what Vixi may do on it, and a stop button." />
        {nodes === null ? <View style={{ marginTop: space(4) }}><SkeletonRows n={2} /></View> : computers.length === 0 ? (
          <Empty icon="laptop-outline" title="No computer yet" body="Open the Vixi app on your Mac or PC and sign in with this account. It connects by itself, or scan the code it shows."
            action={limit ? undefined : <Button title="Scan the computer's code" icon="qr-code-outline" onPress={() => router.push("/computers/pair")} testID="computers-scan" />} />
        ) : null}
        {computers.map((n, i) => (
          <Animated.View key={n.id} layout={motion(LinearTransition)}>
            <Stagger i={i}><ComputerCard node={n} onRun={(task) => void runTask(router, n, task)} /></Stagger>
          </Animated.View>
        ))}

        {limit ? <><SectionTitle>Add a computer</SectionTitle><UpgradeNote message={limit} testID="computers-upgrade" /></> : computers.length > 0 ? (
          <>
            <SectionTitle>Add a computer</SectionTitle>
            <Card>
              <Text style={type.small}>Open the Vixi app on your Mac or PC. It connects by itself when you sign in, or scan the code it shows. Windows and Linux computers can run files and commands.</Text>
              <View style={styles.foot}>
                <Button title="Scan the computer's code" kind="secondary" size="md" icon="qr-code-outline" onPress={() => router.push("/computers/pair")} testID="computers-scan" />
              </View>
            </Card>
          </>
        ) : null}
      </ScrollView>
    </View>
  );
}

async function runTask(router: ReturnType<typeof useRouter>, node: ComputerNode, task: string) {
  router.push({ pathname: "/session/[id]", params: { id: "new", prompt: macTaskPrompt(node, task) } });
}

function ComputerCard({ node, onRun }: { node: ComputerNode; onRun: (task: string) => void }) {
  const st = controlState(node);
  const control = hasControl(node);
  const waiting = useStore((s) => s.nodeApprovals.filter((a) => a.nodeId === node.id));
  const [task, setTask] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const cs = node.computer_status;

  const stop = () => {
    const go = async () => {
      setBusy(true); setMsg(null);
      try {
        await hermes.emergencyStopNode(node.id);
        setMsg("Stopped. Vixi can't use this Mac until you turn control back on in the Vixi AI app on it.");
      } catch (e) { setMsg(e instanceof Error ? sanitizeServerCopy(e.message, Platform.OS) : "Couldn't reach the Mac. Press the stop shortcut on the Mac itself."); }
      finally { setBusy(false); void refreshComputers(); }
    };
    if (Platform.OS === "web") { void go(); return; }
    Alert.alert(`Stop ${node.name}?`, "Vixi stops using this Mac right away and every waiting action is declined. You turn it back on from the Mac.", [
      { text: "Cancel", style: "cancel" }, { text: "Stop now", style: "destructive", onPress: () => void go() },
    ]);
  };

  return (
    <Card style={{ marginTop: space(4) }} testID={`computer-${node.id}`}>
      <View style={styles.head}>
        <IconTile icon="laptop-outline" />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={type.heading} numberOfLines={1}>{node.name}</Text>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Dot tone={node.online ? "on" : "off"} size={6} />
            <Text style={[type.small, { flex: 1 }]} numberOfLines={1}>{platformName(node)} · {node.online ? "Online" : node.last_seen ? agoPhrase(node.last_seen, Date.now(), "Last seen") : "Offline"}</Text>
          </View>
        </View>
        <Pill label={st.label} tone={TONE[st.tone]} testID={`computer-state-${node.id}`} />
      </View>
      <Text style={[type.body, { marginTop: space(3) }]} testID={`computer-detail-${node.id}`}>{st.detail}</Text>

      {control && cs ? (
        <View style={{ marginTop: space(3), gap: space(2) }}>
          <Perm ok={cs.permissions.accessibility} label="Accessibility" />
          <Perm ok={cs.permissions.screen_recording} label="Screen Recording" />
          <Perm ok={cs.apps > 0} label={cs.apps > 0 ? `${cs.apps} app${cs.apps === 1 ? "" : "s"} allowed` : "No apps allowed yet"} />
          <Perm ok={cs.approval} label={cs.approval ? "Asks before each action" : "Asks before each action: off"} warnOff />
        </View>
      ) : null}

      {waiting.length ? (
        <View style={styles.waiting} testID={`computer-waiting-${node.id}`}>
          <Text style={styles.waitingTitle}>Waiting for you</Text>
          {waiting.map((a) => (
            <View key={a.id} style={{ marginTop: space(2) }}>
              <Text style={type.body}>{a.summary}</Text>
              <Button title="Review" size="sm" kind="secondary" style={{ alignSelf: "flex-start", marginTop: space(2) }} onPress={() => reviewNodeApproval(a.id)} testID={`computer-review-${a.id}`} />
            </View>
          ))}
        </View>
      ) : null}

      {control ? (
        <>
          <View style={styles.divider} />
          <Field label="Run on this Mac" placeholder="e.g. Open Notes and make a list of my meetings" value={task} onChangeText={setTask} editable={canRunTask(node)} testID={`computer-task-${node.id}`} />
          <View style={{ flexDirection: "row", justifyContent: "space-between", gap: space(2), marginTop: space(1) }}>
            <Button title="Emergency stop" icon="hand-left" kind="danger" size="md" busy={busy} disabled={!canEmergencyStop(node)} onPress={stop} testID={`computer-stop-${node.id}`} />
            <Button title="Send task" icon="paper-plane" size="md" disabled={!canRunTask(node) || !task.trim()} onPress={() => onRun(task)} testID={`computer-run-${node.id}`} />
          </View>
          {msg ? <Text style={[type.small, { marginTop: space(3) }]} accessibilityLiveRegion="polite" testID={`computer-msg-${node.id}`}>{msg}</Text> : null}
        </>
      ) : null}
    </Card>
  );
}

function Perm({ ok, label, warnOff }: { ok: boolean; label: string; warnOff?: boolean }) {
  return (
    // One element for VoiceOver ("Screen Recording, allowed"): the icon glyph alone read as an empty text (iOS QA r2).
    <View style={{ flexDirection: "row", alignItems: "center", gap: space(2) }} accessible accessibilityLabel={`${label}, ${ok ? "allowed" : "not allowed"}`}>
      <Ionicons name={ok ? "checkmark" : "alert-circle"} accessible={false} importantForAccessibility="no" size={16} color={ok ? colors.success : warnOff ? colors.warnText : colors.dangerText} />
      <Text style={[type.small, !ok && { color: colors.text }]}>{label}</Text>
    </View>
  );
}

const styles = themed(() => StyleSheet.create({
  head: { flexDirection: "row", alignItems: "center", gap: space(3) },
  foot: { flexDirection: "row", justifyContent: "flex-end", marginTop: space(4) },
  divider: { height: StyleSheet.hairlineWidth, backgroundColor: colors.border, marginVertical: space(4) },
  waiting: { marginTop: space(4), padding: space(3), borderRadius: radius.field, backgroundColor: colors.warnSoft },
  waitingTitle: { fontSize: size.label, fontWeight: weight.semibold, color: colors.warnText, fontFamily: font.text },
}));
