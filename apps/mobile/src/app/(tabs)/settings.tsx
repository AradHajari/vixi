// Settings hub: one short grouped list of chevron rows. Each row opens a sub-page (src/app/settings/[section].tsx):
// Account, Usage, Appearance, Approvals, Notifications, Devices, Danger zone. Sign out is a quiet neutral row here; the
// destructive Delete account row lives on the Danger zone page, in red.
import { RefreshControl, ScrollView, Text, View, Alert, Platform } from "react-native";
import { TabHeader } from "@/components/ScreenHeader";
import { useRouter } from "expo-router";
import { useState } from "react";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Constants from "expo-constants";
import { Card, PageTitle, Row, SectionTitle, useScrolled } from "@/components/ui";
import { openLegal } from "@/components/Legal";
import { openWhatTutiCanDo } from "@/lib/onboardingStore";
import { PRIVACY_URL, TERMS_URL } from "@/lib/policy";
import { refreshMe, signOut, useStore } from "@/lib/store";
import { openReport } from "@/lib/trust/reportStore";
import { refreshOrg } from "@/lib/workStore";
import { colors, space, type } from "@/theme";

export default function SettingsScreen() {
  const insets = useSafeAreaInsets();
  const { scrolled, scrollProps } = useScrolled();
  const router = useRouter();
  const user = useStore((s) => s.user);
  const [refreshing, setRefreshing] = useState(false);
  const go = (section: string) => () => router.push(`/settings/${section}` as never);

  const confirmSignOut = () => {
    const out = async () => { try { await signOut(); } finally { router.replace("/sign-in"); } };
    if (Platform.OS === "web") { void out(); return; }
    Alert.alert("Sign out?", "This device will need to sign in again.", [{ text: "Cancel", style: "cancel" }, { text: "Sign out", style: "destructive", onPress: () => void out() }]);
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <TabHeader title="Settings" scrolled={scrolled} right={null} />
      <ScrollView {...scrollProps} contentContainerStyle={{ paddingHorizontal: space(4), paddingBottom: space(16) + insets.bottom }}
        refreshControl={<RefreshControl tintColor={colors.textDim} refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await Promise.all([refreshMe(), refreshOrg()]); setRefreshing(false); }} />}>
        <PageTitle title="Settings" />

        <SectionTitle>You</SectionTitle>
        <Card>
          <Row icon="person-outline" title="Account" subtitle={user?.email ?? "Plan, password, payments"} onPress={go("account")} testID="settings-open-account" />
          <Row icon="speedometer-outline" title="Usage" subtitle="Today's AI allowance" onPress={go("usage")} testID="settings-open-usage" />
          <Row icon="color-palette-outline" title="Appearance" onPress={go("appearance")} testID="settings-open-appearance" />
          <Row icon="notifications-outline" title="Notifications" onPress={go("notifications")} testID="settings-open-notifications" />
        </Card>

        <SectionTitle>Vixi can use</SectionTitle>
        <Card>
          <Row icon="git-network-outline" title="Connections" subtitle="Google, Outlook, apps Vixi can use" onPress={() => router.push("/connections" as never)} testID="settings-open-connections" />
          <Row icon="calendar-outline" title="Calendar" subtitle="Calendars, week start, working hours, reminders" onPress={() => router.push("/calendar-settings" as never)} testID="settings-open-calendar" />
          <Row icon="flash-outline" title="Automations" subtitle="Scheduled and conditional tasks" onPress={() => router.push("/automations" as never)} testID="settings-open-automations" />
        </Card>

        <SectionTitle>Safety and devices</SectionTitle>
        <Card>
          <Row icon="shield-checkmark-outline" title="Approvals" subtitle="When Vixi asks, spending limits, privacy" onPress={go("approvals")} testID="settings-open-approvals" />
          <Row icon="key-outline" title="Saved credentials" subtitle="Logins and keys Vixi can use" onPress={go("credentials")} testID="settings-open-credentials" />
          <Row icon="laptop-outline" title="Devices" subtitle="Vixi, computers, signed-in devices" onPress={go("devices")} testID="settings-open-devices" />
        </Card>

        <SectionTitle>Help</SectionTitle>
        <Card>
          <Row icon="sparkles-outline" title="What Vixi can do" onPress={openWhatTutiCanDo} testID="settings-tips" />
          <Row icon="bug-outline" title="Report a problem" onPress={() => void openReport("/settings")} testID="settings-report" />
          <Row icon="document-text-outline" title="Terms" onPress={() => openLegal(TERMS_URL)} testID="settings-terms" />
          <Row icon="lock-closed-outline" title="Privacy Policy" onPress={() => openLegal(PRIVACY_URL)} testID="settings-privacy" />
        </Card>

        <View style={{ height: space(8) }} />
        <Card>
          <Row icon="log-out-outline" title="Sign out" onPress={confirmSignOut} testID="sign-out" />
          <Row icon="warning-outline" title="Danger zone" subtitle="Delete your account" onPress={go("danger")} testID="settings-open-danger" />
        </Card>

        <Text style={[type.caption, { textAlign: "center", marginTop: space(6) }]}>Vixi {Constants.expoConfig?.version ?? ""}</Text>
      </ScrollView>
    </View>
  );
}
