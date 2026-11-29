// The top-level screens (Home, Chats, Calendar, Inbox, Work, Connections, Settings). There is no tab bar: like the web
// app's single sidebar, the navigation drawer (components/Drawer.tsx, opened from each screen's TabHeader or a drag from
// the left edge) lists them. The navigator stays a Tabs navigator so each screen keeps its state while you move around.
import { tr } from "@/i18n";
import { Redirect, Tabs } from "expo-router";
import { Platform } from "react-native";
import { useStore } from "@/lib/store";
import { REDUCED_MOTION } from "@/lib/motion";
import { colors } from "@/theme";
import { WhatTutiCanDo } from "@/components/WhatTutiCanDo";
import { useWork } from "@/lib/workStore";
import { ScreenBoundary } from "@/components/AppBoundary";
import { ScreenFocus } from "@/lib/screenFocus";

export default function TabsLayout() {
  const signedIn = useStore((s) => s.signedIn);
  const inOrg = useWork((w) => !!w.org);
  if (!signedIn) return <Redirect href="/sign-in" />;
  return (
    <>
    <Tabs
      tabBar={() => null}
      screenLayout={({ children, route }) => <ScreenBoundary name={`tab:${route.name}`}><ScreenFocus>{children}</ScreenFocus></ScreenBoundary>} // one crash screen per screen, the rest of the app stays
      detachInactiveScreens={Platform.OS !== "ios"} // iOS: detaching left a scene blank (header included) after quick switches
      screenOptions={{
        headerShown: false,
        sceneStyle: { backgroundColor: colors.bg },
        animation: REDUCED_MOTION ? "none" : "fade",
      }}
    >
      <Tabs.Screen name="index" options={{ title: tr("Home") }} />
      <Tabs.Screen name="sessions" options={{ title: tr("Chats") }} />
      <Tabs.Screen name="calendar" options={{ title: tr("Calendar") }} />
      <Tabs.Screen name="inbox" options={{ title: tr("Inbox") }} />
      {/* Only for people in an organization (GET /v1/orgs/current); deep links still reach /work/join. */}
      <Tabs.Screen name="work" options={{ title: tr("Work"), href: inOrg ? undefined : null }} />
      <Tabs.Screen name="connections" options={{ title: tr("Connections") }} />
      <Tabs.Screen name="settings" options={{ title: tr("Settings") }} />
    </Tabs>
    <WhatTutiCanDo />
    </>
  );
}
