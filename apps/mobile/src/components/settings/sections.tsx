// The six Settings sub-pages. Each one owns its own state, so opening a page loads only what it shows.
import type { Device } from "@hermes/client";
import { PhoneKitNative } from "@hermes/phonekit";
import { spotlightSupported, clearSpotlight } from "@hermes/spotlight";
import { billingSummary, CONNECTIONS, formatPlanPrice, hasFeature, methodLabel, planDef, REVIEW_MODES, reviewModeInfo } from "@hermes/protocol";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useRef, useState, type ComponentRef } from "react";
import { Alert, AppState, Linking, Platform, RefreshControl, ScrollView, Text, View } from "react-native";
import { DataExportRow, PASSWORD_CLEARED_LEAD, PasswordSheet, VerifyEmailRow } from "@/components/AccountSecurity";
import { DeleteAccountSheet } from "@/components/DeleteAccountSheet";
import { EngineChoice } from "@/components/EngineChoice";
import { RoutePreference } from "@/components/RoutePreference";
import { Button, Card, Empty, Field, haptic, Row, SectionTitle, Segmented, Sheet, SkeletonRows, Stepper, Toggle } from "@/components/ui";
import { agoPhrase } from "@/lib/format";
import { hermes } from "@/lib/hermes";
import { useHapticsEnabled } from "@/lib/haptics";
import { instanceView } from "@/lib/instance";
import { quietPrefs } from "@/lib/nudges";
import { routeOrderOf } from "@/lib/payments";
import { planRowSubtitle, sanitizeServerCopy } from "@/lib/policy";
import { disablePush, enablePush, pushPref, pushSupported } from "@/lib/push";
import { FOCUS_NOTE, fmtMinutes, stepMinutes } from "@/lib/quietHours";
import { isSchoolAdmin } from "@/lib/school";
import { spotlightPrefs } from "@/lib/spotlight";
import { deleteAccount, refreshBilling, refreshComputers, refreshEngine, refreshMe, sendDeleteCode, setState, useStore } from "@/lib/store";
import { openReport, setShakePref, useShakePref } from "@/lib/trust/reportStore";
import { roleLabel } from "@/lib/work";
import { refreshOrg, useWork, work } from "@/lib/workStore";
import { tr } from "@/i18n";
import { disconnectsCard, serviceLabel, vaultMeta } from "@/lib/vault";
import { colors, space, type } from "@/theme";
import { AllowanceCard, usePlanUsage } from "./Allowance";
import { SettingsPage, usePatch } from "./shared";

const KEEP_AWAKE_HOURS = 8;

// ---------------------------------------------------------------- Account
export function AccountSection() {
  const router = useRouter();
  const user = useStore((s) => s.user);
  const billing = useStore((s) => s.billing);
  const org = useWork((w) => w.org);
  const invites = useWork((w) => w.invites);
  const methods = useStore((s) => s.paymentMethods);
  const settings = useStore((s) => s.settings);
  const patch = usePatch();
  const [schoolAdmin, setSchoolAdmin] = useState(false);
  const [leaving, setLeaving] = useState(false);
  // ?password=cleared (after an email-code sign-in removed an unconfirmed password) opens the sheet with the reason.
  const params = useLocalSearchParams<{ password?: string }>();
  const [pwOpen, setPwOpen] = useState<null | { lead: string | null }>(null);
  useEffect(() => {
    if (!params.password) return;
    setPwOpen({ lead: params.password === "cleared" ? PASSWORD_CLEARED_LEAD : null });
    router.setParams({ password: undefined });
  }, [params.password]);
  useEffect(() => { void refreshBilling(); void hermes.work.currentOrg().then((o) => setSchoolAdmin(isSchoolAdmin(o))).catch(() => undefined); }, []);

  const leaveOrg = () => {
    if (!org || !user) return;
    const go = async () => {
      setLeaving(true);
      try { await work.leaveOrg(); await refreshOrg(); }
      catch (e) {
        const st = (e as { status?: number }).status;
        const msg = st === 409 ? `You're the only owner of ${org.org.name}. Make someone else an owner first.` : sanitizeServerCopy(e instanceof Error ? e.message : String(e), Platform.OS, (e as { code?: string })?.code);
        Alert.alert("Couldn't leave", msg);
      } finally { setLeaving(false); }
    };
    if (Platform.OS === "web") { void go(); return; }
    Alert.alert(`Leave ${org.org.name}?`, "You lose access to its spaces, teammates and approvals on every device. Your personal Vixi stays.",
      [{ text: "Cancel", style: "cancel" }, { text: "Leave", style: "destructive", onPress: () => void go() }]);
  };

  return (
    <SettingsPage title="Account" lead="Your sign-in, plan and how Vixi pays.">
      <SectionTitle>You</SectionTitle>
      <Card>
        <Row icon="person-circle-outline" title={user?.name ?? "—"} subtitle={user?.email} testID="settings-account" />
        <Row icon="lock-closed-outline" title="Password" subtitle={user?.hasPassword ? "Signs you in on any device" : "Set one to sign in without an email code"}
          onPress={() => setPwOpen({ lead: null })} testID="settings-password" />
        {billing ? (
          <Row icon="sparkles-outline" title={`Vixi ${billingSummary(billing)}`} testID="settings-plan" onPress={() => router.push("/billing")}
            subtitle={planRowSubtitle(Platform.OS, { intelligence: planDef(billing.plan).intelligence, plan: billing.plan, nextChargeText: billing.nextCharge ? formatPlanPrice(billing.nextCharge.amountMinor) : null })} />
        ) : null}
      </Card>
      {/* Its own group: the row only exists for a password account with an unconfirmed email. */}
      {user && user.emailVerified === false && user.hasPassword ? <Card style={{ marginTop: space(3), paddingVertical: 0 }}><VerifyEmailRow /></Card> : null}

      {schoolAdmin ? (
        <>
          <SectionTitle>School</SectionTitle>
          <Card><Row icon="school-outline" title="School" subtitle="Classes, people, activity and policies" onPress={() => router.push("/learn/school")} testID="settings-school" /></Card>
        </>
      ) : null}

      <SectionTitle>Organization</SectionTitle>
      <Card testID="settings-org">
        {org ? (
          <>
            <Row icon="business-outline" title={org.org.name} subtitle={`${roleLabel(org.membership.role)} · ${org.org.kind === "school" ? "School" : "Vixi for Work"}`} testID="settings-org-name"
              onPress={org.org.kind === "school" ? (schoolAdmin ? () => router.push("/learn/school") : undefined) : () => router.push("/work")} />
            <Row icon="exit-outline" title={leaving ? "Leaving…" : "Leave organization"} danger onPress={leaving ? undefined : leaveOrg} testID="settings-org-leave" />
          </>
        ) : (
          <Row icon="enter-outline" title={invites?.length ? "Join your organization" : "Join with an invite link"}
            subtitle={invites?.length ? `${invites.length} ${invites.length === 1 ? "invite" : "invites"} waiting` : "Paste the link your company sent you"}
            onPress={() => router.push("/work/join")} testID="settings-org-join" />
        )}
      </Card>

      <SectionTitle>Payments</SectionTitle>
      <Card>
        <Row icon="card-outline" title="Payment methods" subtitle={methods?.length ? methods.map((m) => methodLabel(m) + (m.isDefault ? " (default)" : "")).join(", ") : "Add a card for Vixi to pay with"}
          onPress={() => router.push("/payments/methods")} testID="settings-payment-methods" />
        <Row icon="receipt-outline" title="Payment history" subtitle="Receipts and refunds" onPress={() => router.push("/payments/history")} testID="settings-payment-history" />
      </Card>
      <RoutePreference order={routeOrderOf(settings?.paymentRoutes)} onChange={(paymentRoutes) => void patch({ paymentRoutes })} />
      <PasswordSheet open={!!pwOpen} lead={pwOpen?.lead} onClose={() => setPwOpen(null)} />
    </SettingsPage>
  );
}

// ---------------------------------------------------------------- Usage
/** Today's AI allowance (S7): the amount left, when it resets and what counts. Pull to refresh. */
export function UsageSection() {
  const { usage, reload } = usePlanUsage();
  const [refreshing, setRefreshing] = useState(false);
  return (
    <SettingsPage title="Usage" lead="Today's AI allowance and what counts toward it."
      refresh={<RefreshControl tintColor={colors.textDim} refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await reload(); setRefreshing(false); }} />}>
      <View style={{ marginTop: space(4) }}><AllowanceCard usage={usage} onRetry={() => void reload()} /></View>
    </SettingsPage>
  );
}

// ---------------------------------------------------------------- Appearance
export function AppearanceSection() {
  const [hapticsOn, setHapticsOn] = useHapticsEnabled();
  const spot = spotlightPrefs.use();
  const shakeOn = useShakePref();
  return (
    <SettingsPage title="Appearance" lead="Light or dark follows your phone's appearance setting.">
      <SectionTitle>Feel</SectionTitle>
      <Card>
        <Row icon="pulse-outline" title="Haptics" subtitle="Taps and buzzes when you approve, deny or pay"
          right={<Toggle testID="settings-haptics" label="Haptics" value={hapticsOn} onValueChange={setHapticsOn} />} />
        {Platform.OS !== "web" ? (
          <Row icon="phone-portrait-outline" title="Shake to report" subtitle="Shake your phone anywhere to report a problem"
            right={<Toggle testID="settings-shake" label="Shake to report" value={shakeOn} onValueChange={setShakePref} />} />
        ) : null}
      </Card>
      {Platform.OS === "ios" && spotlightSupported() ? (
        <>
          <SectionTitle>Search</SectionTitle>
          <Card testID="settings-spotlight">
            <Row icon="search" title="Chats in Spotlight" subtitle="Adds each chat's title and date to search on this iPhone. Removed when you turn this off or sign out."
              right={<Toggle testID="settings-spotlight-toggle" label="Show chats in Spotlight search" value={spot.enabled}
                onValueChange={(enabled) => { spotlightPrefs.set({ enabled, includePreviews: enabled && spot.includePreviews }); if (!enabled) void clearSpotlight(); }} />} />
            {spot.enabled ? (
              <Row icon="text" title="Include previews" subtitle="Also adds the first line of each chat."
                right={<Toggle testID="settings-spotlight-previews" label="Include chat previews in Spotlight" value={spot.includePreviews} onValueChange={(includePreviews) => spotlightPrefs.set({ ...spot, includePreviews })} />} />
            ) : null}
          </Card>
        </>
      ) : null}
    </SettingsPage>
  );
}

// ---------------------------------------------------------------- Approvals
export function ApprovalsSection() {
  const router = useRouter();
  const settings = useStore((s) => s.settings);
  const patch = usePatch();
  const [caps, setCaps] = useState<{ txn: string; month: string } | null>(null);
  // "Change limits" on a payment card opens this page scrolled to the spending limits (?focus=limits).
  const { focus, at } = useLocalSearchParams<{ focus?: string; at?: string }>();
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const [limitsY, setLimitsY] = useState<number | null>(null);
  useEffect(() => { if (settings) setCaps({ txn: String(settings.spendCapPerTxn), month: String(settings.spendCapMonthly) }); }, [settings?.spendCapPerTxn, settings?.spendCapMonthly]);
  useEffect(() => { if (focus === "limits" && limitsY !== null) scrollRef.current?.scrollTo({ y: Math.max(0, limitsY - space(2)), animated: true }); }, [focus, at, limitsY]);
  const info = reviewModeInfo(settings?.reviewMode);
  // The Auto-mode allow-list lives on the web app; this phone only shows the plain rule.
  const description = info.description.replace(/ unless you allowed them in Settings → Auto mode\./, ".");
  return (
    <SettingsPage title="Approvals" lead="When Vixi asks first, how much it can spend, and what it knows." scrollRef={scrollRef}>
      <SectionTitle>When Vixi asks</SectionTitle>
      <Card>
        <Segmented testID="settings-review" value={settings?.reviewMode ?? "manual"} label="Approvals"
          options={REVIEW_MODES.map((r) => ({ value: r.value, label: r.short }))}
          onChange={(v) => void patch({ reviewMode: v }).then(() => hermes.refreshInstanceSettings().catch(() => undefined))} />
        <Text style={[type.small, { marginTop: space(3) }]} testID="settings-review-desc">{info.label}: {description}</Text>
        <Text style={[type.small, { marginTop: space(2) }]} testID="settings-review-floors">Vixi never reads its own protected secrets or operates the Vixi app itself, in any mode. You can also change this for one chat from the chat screen.</Text>
      </Card>

      <View onLayout={(e) => setLimitsY(e.nativeEvent.layout.y)} testID="settings-limits-anchor" />
      <SectionTitle>Spending limits</SectionTitle>
      <Card testID="settings-limits">
        <Text style={[type.small, { marginBottom: space(3) }]}>Vixi can never pay more than these. A payment above them asks you to raise the limit as part of approving it. Payments always need a hold plus Face ID or fingerprint.</Text>
        <View style={{ flexDirection: "row", gap: space(3) }}>
          <View style={{ flex: 1 }}>
            <Field label={`Per purchase (${settings?.currency ?? "CAD"})`} keyboardType="decimal-pad" value={caps?.txn ?? ""} testID="settings-cap-txn"
              onChangeText={(t) => setCaps((c) => ({ txn: t, month: c?.month ?? "" }))}
              onEndEditing={() => { const n = Number(caps?.txn); if (n >= 0 && isFinite(n)) void patch({ spendCapPerTxn: n }); }} />
          </View>
          <View style={{ flex: 1 }}>
            <Field label="Per month" keyboardType="decimal-pad" value={caps?.month ?? ""} testID="settings-cap-month"
              onChangeText={(t) => setCaps((c) => ({ txn: c?.txn ?? "", month: t }))}
              onEndEditing={() => { const n = Number(caps?.month); if (n >= 0 && isFinite(n)) void patch({ spendCapMonthly: n }); }} />
          </View>
        </View>
      </Card>

      <SectionTitle>Privacy</SectionTitle>
      <Card>
        <Row icon="eye-outline" title="What Vixi touched today" subtitle="Apps, files and actions, with switches to take access away" onPress={() => router.push("/activity")} testID="settings-activity" />
        <Row icon="library-outline" title="What Vixi knows" subtitle="See, edit, export or reset what Vixi remembers" onPress={() => router.push("/knows")} testID="settings-knows" />
      </Card>
      <Card style={{ marginTop: space(3), paddingVertical: 0 }}><DataExportRow /></Card>
    </SettingsPage>
  );
}

// ---------------------------------------------------------------- Notifications
export function NotificationsSection() {
  const router = useRouter();
  const pushOn = pushPref.use();
  const [pushBusy, setPushBusy] = useState(false);
  const wentToSettings = useRef(false);
  const quiet = quietPrefs.use();
  const [notifAccess, setNotifAccess] = useState<boolean | null>(null);
  useEffect(() => { if (PhoneKitNative && Platform.OS === "android") setNotifAccess(PhoneKitNative.notificationAccessGranted()); }, []);
  const togglePush = async (on: boolean) => {
    setPushBusy(true);
    try {
      if (!on) { await disablePush(); return; }
      const r = await enablePush();
      if (!r.ok && r.reason === "denied") {
        // Take them straight to this app's page in phone Settings; coming back turns it on by itself (below).
        Alert.alert("Notifications are off", r.message, [{ text: "Not now", style: "cancel" }, { text: "Allow in Settings", onPress: () => { wentToSettings.current = true; void Linking.openSettings(); } }]);
      } else if (!r.ok) Alert.alert("Notifications", r.message);
    } finally { setPushBusy(false); }
  };
  useEffect(() => {
    const sub = AppState.addEventListener("change", (st) => { if (st !== "active" || !wentToSettings.current) return; wentToSettings.current = false; if (!pushPref.get()) void enablePush().catch(() => {}); });
    return () => sub.remove();
  }, []);
  return (
    <SettingsPage title="Notifications" lead="What reaches you, and when.">
      <SectionTitle>On this phone</SectionTitle>
      <Card>
        <Row icon="notifications-outline" title="Notifications"
          subtitle={pushSupported() ? "When a chat finishes or needs you, plus approvals" : "Not available in this build of Vixi AI yet. Chats and approvals still show here when you open the app."}
          right={<Toggle testID="settings-push" label="Notifications on this phone" value={pushOn && pushSupported()} disabled={pushBusy || !pushSupported()} onValueChange={(v) => void togglePush(v)} />} />
        {Platform.OS === "android" ? (
          <Row icon="notifications-circle-outline" title="Notification access" subtitle={notifAccess ? "Vixi can read notifications and control media" : "Lets Vixi read notifications and control music"}
            right={<Button title={notifAccess ? "Manage" : "Enable"} kind="secondary" size="sm" onPress={() => PhoneKitNative?.openNotificationAccessSettings()} />} />
        ) : null}
      </Card>

      <SectionTitle>Quiet hours</SectionTitle>
      <Card testID="settings-quiet">
        <Row icon="moon-outline" title="Hold non-urgent nudges" subtitle="Reminders and digests wait until quiet hours end. Approvals, payments and security alerts always come through."
          right={<Toggle testID="settings-quiet-toggle" label="Quiet hours" value={quiet.enabled} onValueChange={(enabled) => quietPrefs.set({ ...quiet, enabled })} />} />
        {quiet.enabled ? (
          <>
            <Row title="From" right={<Stepper label="Quiet hours start" valueText={fmtMinutes(quiet.startMin)} onStep={(d) => quietPrefs.set({ ...quiet, startMin: stepMinutes(quiet.startMin, d * 30) })} testID="settings-quiet-start" />} />
            <Row title="Until" right={<Stepper label="Quiet hours end" valueText={fmtMinutes(quiet.endMin)} onStep={(d) => quietPrefs.set({ ...quiet, endMin: stepMinutes(quiet.endMin, d * 30) })} testID="settings-quiet-end" />} />
          </>
        ) : null}
      </Card>
      <Text style={[type.small, { marginTop: space(2), paddingHorizontal: 4 }]} testID="settings-quiet-focus">{FOCUS_NOTE}</Text>

      <SectionTitle>Places</SectionTitle>
      <Card>
        <Row icon="location-outline" title="Place reminders and leave alerts" subtitle="Off by default. Works on this phone only, while Vixi is open." onPress={() => router.push("/places")} testID="settings-places" />
      </Card>
    </SettingsPage>
  );
}

// ---------------------------------------------------------------- Devices
export function DevicesSection() {
  const router = useRouter();
  const settings = useStore((s) => s.settings);
  const instance = useStore((s) => s.instance);
  const live = useStore((s) => s.live);
  const engine = useStore((s) => s.engine);
  const billing = useStore((s) => s.billing);
  const patch = usePatch();
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const canKeepAwake = !billing || hasFeature(billing.plan, "keepAwake");
  const canBestOfTwo = !billing || hasFeature(billing.plan, "bestOfTwo");
  const toPro = () => router.push("/billing");
  const loadDevices = () => hermes.devices().then(setDevices).catch(() => setDevices([]));
  useEffect(() => { void loadDevices(); void refreshEngine(); void refreshBilling(); }, []);
  const keepAwake = !!settings?.keepAwakeUntil && Date.parse(settings.keepAwakeUntil) > Date.now();
  const iv = instanceView(instance?.status, live, instance?.queue);

  const revoke = (d: Device) => {
    const go = async () => { await hermes.revokeDevice(d.id); await loadDevices(); };
    if (Platform.OS === "web") { void go(); return; }
    Alert.alert(`Sign out ${d.name}?`, "That device loses access within seconds.", [{ text: "Cancel", style: "cancel" }, { text: "Revoke", style: "destructive", onPress: () => void go() }]);
  };
  // Rename a phone, browser or computer. Control keeps the name; the computers list and Mac approvals follow.
  const [renaming, setRenaming] = useState<Device | null>(null);
  const [newName, setNewName] = useState("");
  const [renameBusy, setRenameBusy] = useState(false);
  const [renameErr, setRenameErr] = useState<string | null>(null);
  const [renamed, setRenamed] = useState<string | null>(null);
  const openRename = (d: Device) => { setRenaming(d); setNewName(d.name); setRenameErr(null); setRenamed(null); };
  const renameReady = !!renaming && !!newName.trim() && newName.trim() !== renaming.name;
  const saveRename = async () => {
    if (!renaming || !renameReady || renameBusy) return;
    setRenameBusy(true); setRenameErr(null);
    try {
      const u = await hermes.renameDevice(renaming.id, newName.trim());
      haptic.success();
      setRenamed(`Renamed to ${u.name}`);
      setRenaming(null);
      void loadDevices();
      void refreshComputers();
    } catch (e) {
      setRenameErr(e instanceof Error ? sanitizeServerCopy(e.message, Platform.OS, (e as { code?: string })?.code) : "Couldn't rename it. Try again.");
    } finally { setRenameBusy(false); }
  };

  return (
    <SettingsPage title="Devices" lead="Vixi's own computer, your computers, and where you are signed in."
      refresh={<RefreshControl tintColor={colors.textDim} refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await Promise.all([refreshMe(), loadDevices(), refreshEngine()]); setRefreshing(false); }} />}>
      <SectionTitle>Vixi</SectionTitle>
      <Card>
        <Row icon="pulse-outline" title={iv.title} subtitle={instance?.lastActiveAt ? agoPhrase(instance.lastActiveAt, Date.now(), "Last active") : iv.subtitle}
          right={instance?.status === "running" ? <Button title="Sleep" kind="secondary" size="sm" testID="instance-sleep" onPress={() => void hermes.sleep().then((i) => setState({ instance: i })).catch((e) => Alert.alert("Couldn't put Vixi to sleep", sanitizeServerCopy(e instanceof Error ? e.message : String(e), Platform.OS)))} />
            : <Button title="Wake" kind="secondary" size="sm" testID="instance-wake" onPress={() => void hermes.wake().then((i) => setState({ instance: i })).catch((e) => Alert.alert("Couldn't wake Vixi", sanitizeServerCopy(e instanceof Error ? e.message : String(e), Platform.OS)))} />} />
        {canKeepAwake || keepAwake ? (
          <Row icon="moon-outline" title="Keep awake" subtitle={keepAwake ? `Until ${new Date(settings!.keepAwakeUntil!).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : `Stay on for ${KEEP_AWAKE_HOURS} h instead of sleeping when idle`}
            right={<Toggle testID="settings-keepawake" label="Keep awake" value={keepAwake}
              onValueChange={(on) => void patch({ keepAwakeUntil: on ? new Date(Date.now() + KEEP_AWAKE_HOURS * 3600_000).toISOString() : null })} />} />
        ) : (
          <Row icon="lock-closed-outline" title="Keep awake" subtitle="Part of Vixi Pro. Tap to see plans" onPress={toPro} testID="settings-keepawake-upgrade" />
        )}
      </Card>

      <SectionTitle>Coding engine</SectionTitle>
      <EngineChoice />
      <Card style={{ marginTop: engine?.needsChoice && !settings?.codingDefaultEngine ? space(3) : 0 }}>
        <Text style={[type.small, { marginBottom: space(3) }]}>
          {engine ? `Using ${engine.engine === "claude_code" ? "Claude Code" : engine.engine === "codex" ? "Codex" : "Vixi itself"} for coding.` : "Connect Claude Code or Codex in Connections."}
        </Text>
        <Segmented testID="settings-engine" label="Default engine"
          value={settings?.codingDefaultEngine && engine?.connected[settings.codingDefaultEngine] ? settings.codingDefaultEngine : null}
          options={[
            { value: "claude_code", label: "Claude Code", disabled: !engine?.connected.claude_code },
            { value: "codex", label: "Codex", disabled: !engine?.connected.codex },
          ]}
          onChange={(v) => void patch({ codingDefaultEngine: v })} />
      </Card>
      <Card style={{ marginTop: space(3) }}>
        {canBestOfTwo || settings?.bestOfTwo ? (
          <Row icon="git-compare-outline" title="Best of two" subtitle="Run both engines and compare"
            right={<Toggle label="Best of two" value={!!settings?.bestOfTwo} onValueChange={(on) => void patch({ bestOfTwo: on })} />} />
        ) : (
          <Row icon="lock-closed-outline" title="Best of two" subtitle="Part of Vixi Pro. Tap to see plans" onPress={toPro} testID="settings-besttwo-upgrade" />
        )}
      </Card>

      <SectionTitle>Computers</SectionTitle>
      <Card>
        <Row icon="laptop-outline" title="Computers" subtitle="Status, approvals from your phone, emergency stop" onPress={() => router.push("/computers")} testID="settings-computers" />
        <Row icon="add-circle-outline" title="Add a computer" subtitle="Open Vixi on your Mac or PC, then scan its code" onPress={() => router.push("/computers/pair")} testID="settings-add-computer" />
      </Card>

      <SectionTitle>Signed in on</SectionTitle>
      <View testID="settings-devices">
        {!devices ? <SkeletonRows n={2} /> : null}
        {devices?.length ? (
        <Card>
        {devices.filter((d) => !d.revokedAt).map((d) => (
          <Row key={d.id} icon={d.platform === "ios" ? "phone-portrait" : d.platform === "android" ? "phone-portrait-outline" : d.platform === "web" ? "globe" : d.platform === "browser" ? (d.os === "safari" ? "compass" : "logo-chrome") : "laptop"}
            title={d.name + (d.current ? " (this device)" : "")} subtitle={`${deviceKind(d)} · ${d.lastSeenAt ? agoPhrase(d.lastSeenAt, Date.now(), "seen") : "never seen"}`}
            testID={`device-${d.id}`}
            right={
              // Separate buttons (not a tappable row) so VoiceOver and TalkBack reach Rename and Revoke on their own.
              <View style={{ flexDirection: "row", gap: space(2) }}>
                <Button title="Rename" kind="secondary" size="sm" onPress={() => openRename(d)} hint={`Rename ${d.name}`} testID={`rename-${d.id}`} />
                {d.current ? null : <Button title="Revoke" kind="danger" size="sm" onPress={() => revoke(d)} testID={`revoke-${d.id}`} />}
              </View>
            } />
        ))}
        </Card>
        ) : null}
        {renamed ? <Text style={[type.small, { marginTop: space(2), paddingHorizontal: 4 }]} accessibilityLiveRegion="polite" testID="device-renamed">{renamed}</Text> : null}
        {devices && !devices.length ? <Text style={[type.small, { paddingHorizontal: 4 }]}>No devices.</Text> : null}
      </View>
      <Sheet open={!!renaming} onClose={() => setRenaming(null)} title="Rename device" testID="rename-device-sheet"
        footer={<Button title="Save" busy={renameBusy} disabled={!renameReady} onPress={() => void saveRename()} testID="rename-device-save" />}>
        <Field label="Name" value={newName} onChangeText={(v) => { setNewName(v); setRenameErr(null); }} maxLength={80} autoFocus
          autoCapitalize="words" returnKeyType="done" onSubmitEditing={() => void saveRename()} testID="rename-device-field" />
        {renameErr ? <Text style={[type.small, { color: colors.dangerText }]} accessibilityLiveRegion="polite" testID="rename-device-error">{renameErr}</Text> : null}
      </Sheet>
    </SettingsPage>
  );
}

/** "Chrome extension" for browsers paired through Vixi for Chrome; the platform otherwise. */
function deviceKind(d: { platform: string; os?: string | null }): string {
  if (d.platform !== "browser") return d.platform;
  if (d.os === "safari") return "Safari";
  const os = d.os ?? "chrome";
  return `${os[0]!.toUpperCase()}${os.slice(1)} extension`;
}

// ---------------------------------------------------------------- Danger
export function DangerSection() {
  const router = useRouter();
  const user = useStore((s) => s.user);
  const [deleting, setDeleting] = useState(false);
  return (
    <SettingsPage title="Danger zone" lead="Deleting your account removes your chats, memory and connections for good. It can't be undone.">
      <View style={{ height: space(6) }} />
      <Card>
        <Row icon="trash-outline" title="Delete account" subtitle="Remove your account and everything in it" danger onPress={() => setDeleting(true)} testID="delete-account" />
      </Card>
      <DeleteAccountSheet open={deleting} onClose={() => setDeleting(false)} email={user?.email}
        onDelete={async (e, proof) => { await deleteAccount(e, proof); setDeleting(false); router.replace("/sign-in"); }} sendCode={sendDeleteCode} />
    </SettingsPage>
  );
}

// ---------------------------------------------------------------- Saved credentials (web: Settings > Memory and data > Saved credentials)
type VaultItem = Awaited<ReturnType<typeof hermes.vault>>[number];
export function CredentialsSection() {
  const [items, setItems] = useState<VaultItem[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const load = () => hermes.vault().then((v) => { setItems(v); setErr(null); }).catch((e) => setErr(sanitizeServerCopy(e instanceof Error ? e.message : String(e), Platform.OS)));
  useEffect(() => { void load(); }, []);
  const remove = (v: VaultItem) => {
    const name = serviceLabel(v.service);
    const hint = disconnectsCard(v.service) ? "This also disconnects this service. Vixi stops using it until you connect it again." : "Vixi will ask again the next time it needs it.";
    Alert.alert("Delete credential?", `${name}\n${tr(hint)}`, [{ text: "Cancel", style: "cancel" }, { text: "Delete", style: "destructive", onPress: () => {
      setBusyId(v.id);
      hermes.deleteVaultItem(v.id)
        .then(() => { haptic.success(); setItems((l) => l?.filter((x) => x.id !== v.id) ?? null); void refreshMe(); })
        .catch((e) => Alert.alert("Couldn't delete it", sanitizeServerCopy(e instanceof Error ? e.message : String(e), Platform.OS)))
        .finally(() => setBusyId(null));
    } }]);
  };
  return (
    <SettingsPage title="Saved credentials" lead="Saved logins and keys live in your encrypted vault. Their values are never shown.">
      <View style={{ height: space(6) }} />
      {err ? <View testID="vault-error"><Empty icon="alert-circle-outline" title="Couldn't load your credentials" body={err} action={<Button title="Try again" kind="secondary" size="md" onPress={() => void load()} />} /></View> : null}
      {items === null && !err ? <SkeletonRows n={3} /> : null}
      {items?.length === 0 ? <View testID="vault-empty"><Empty icon="key-outline" title="Nothing saved yet" body="When Vixi needs a login, it asks with a secure form." /></View> : null}
      {items && items.length > 0 ? (
        <Card>
          {items.map((v) => (
            <Row key={v.id} icon="key-outline" title={serviceLabel(v.service) + (v.name && v.name !== v.service && v.name !== serviceLabel(v.service) ? ` · ${v.name}` : "")} subtitle={vaultMeta(v.createdAt, v.lastUsedAt)} testID={`vault-item-${v.id}`}
              right={<Button title="Delete" kind="secondary" size="sm" disabled={busyId === v.id} testID={`vault-delete-${v.id}`} onPress={() => remove(v)} />} />
          ))}
        </Card>
      ) : null}
    </SettingsPage>
  );
}
