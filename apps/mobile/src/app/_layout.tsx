import "@/i18n/patch";
import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import * as SystemUI from "expo-system-ui";
import * as SplashScreen from "expo-splash-screen";
import { useEffect } from "react";
import { AppState, useWindowDimensions, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { PlaceBanner } from "@/components/PlaceBanner";
import { refreshPlaces, startPlaces } from "@/lib/places/service";
import { AppBoundary, ScreenBoundary } from "@/components/AppBoundary";
import { ScreenFocus } from "@/lib/screenFocus";
import { NodeApprovalHost } from "@/components/NodeApprovalHost";
import { PhoneApprovalHost } from "@/components/PhoneApprovalHost";
import { SpotlightHost } from "@/components/SpotlightHost";
import { ReportHost } from "@/components/ReportHost";
import { ToastHost } from "@/components/Toast";
import { DrawerHost } from "@/components/Drawer";
import { isBusy } from "@/lib/busy";
import { REDUCED_MOTION } from "@/lib/motion";
import { startNetWatch } from "@/lib/trust/netState";
import { startOutboxFlusher } from "@/lib/trust/flusherService";
import { loadTrustStores } from "@/lib/trust/outboxStore";
import { StripeRoot } from "@/components/StripeRoot";
import { WorkBanner } from "@/components/work/WorkBanner";
import { contentMaxWidth } from "@/lib/layout";
import { startIap } from "@/lib/iap";
import { startNotifications, syncPush, useNotificationRouting } from "@/lib/push";
import { useTimeBackground } from "@/lib/time/notify";
import { isSelfHosted, serverReady } from "@/lib/server";
import { boot, useStore } from "@/lib/store";
import { colors, isDark, useAppearance } from "@/theme";

void SystemUI.setBackgroundColorAsync(colors.bg);
// Hold the native splash until boot finishes (no splash -> blank -> Home flash); never longer than 3 s.
void SplashScreen.preventAutoHideAsync().catch(() => {});

export default function RootLayout() {
  const booted = useStore((s) => s.booted);
  const paymentsConfig = useStore((s) => s.paymentsConfig);
  const signedIn = useStore((s) => s.signedIn);
  useEffect(() => {
    if (booted) { void SplashScreen.hideAsync().catch(() => {}); return; }
    const t = setTimeout(() => { void SplashScreen.hideAsync().catch(() => {}); }, 3000);
    return () => clearTimeout(t);
  }, [booted]);
  useEffect(() => {
    let stops: Array<() => void> = [];
    let gone = false;
    // The chosen server first: nothing may reach the other one.
    void serverReady.then(() => {
      if (gone) return;
      void boot(); void loadTrustStores();
      stops = [startNetWatch(), startOutboxFlusher()];
    });
    return () => { gone = true; stops.forEach((stop) => stop()); };
  }, []);
  // In-app subscriptions: listen to the store and retry unverified purchases now and on every return to the foreground.
  useEffect(() => (signedIn && !isSelfHosted() ? startIap() : undefined), [signedIn]);
  // Chat notifications (lib/push.ts): one foreground handler, re-send the token when on, taps open the chat.
  useEffect(() => { startNotifications(); }, []);
  useEffect(() => { if (signedIn) void syncPush(); }, [signedIn]);
  useNotificationRouting(booted && signedIn);
  useTimeBackground(booted && signedIn); // calendar cache, 48 h local reminders, reminder actions, quiet-hours sink, location triggers
  // Place reminders + leave alerts: re-check when Vixi AI opens and each time it returns to the foreground (no background work).
  useEffect(() => {
    startPlaces();
    void refreshPlaces();
    const sub = AppState.addEventListener("change", (st) => { if (st === "active") void refreshPlaces(); });
    return () => sub.remove();
  }, []);

  // Follow the system appearance while running: the palette is swapped in place and only the navigator is re-keyed so
  // every screen re-reads it. Navigation state lives above the layout, so the stack and current screen are kept (no
  // router.replace); the switch waits while an answer is streaming (lib/busy.ts); drafts are persisted by the composer.
  const { width } = useWindowDimensions();
  const maxW = contentMaxWidth(width);
  const themeKey = useAppearance(() => !isBusy());
  useEffect(() => { if (themeKey !== 0) void SystemUI.setBackgroundColorAsync(colors.bg); }, [themeKey]);

  return (
    <GestureHandlerRootView style={{ flex: 1, backgroundColor: colors.bg }}>
      <SafeAreaProvider>
        <StripeRoot config={paymentsConfig}>
        <>
        <StatusBar style={isDark ? "light" : "dark"} />
        <View style={{ flex: 1, width: "100%", maxWidth: maxW, alignSelf: "center", backgroundColor: colors.bg }}>
        {booted ? (
          <AppBoundary resetKey={themeKey}>
          {/* Only an actual palette change re-keys the navigator (never a content-size / Dynamic Type change: those re-render in place). */}
          {/* Every screen has its own crash screen (screenLayout), so one broken screen never takes the app down with it. */}
          <Stack key={themeKey} screenLayout={({ children, route }) => <ScreenBoundary name={route.name}><ScreenFocus>{children}</ScreenFocus></ScreenBoundary>} screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.bg }, animation: REDUCED_MOTION ? "none" : "slide_from_right" }}>
            <Stack.Screen name="(tabs)" options={{ animation: "fade" }} />
            <Stack.Screen name="sign-in" options={{ animation: "fade" }} />
            <Stack.Screen name="creating" options={{ animation: "fade", gestureEnabled: false }} />
            <Stack.Screen name="session/[id]" />
            <Stack.Screen name="w/[id]" />
            <Stack.Screen name="payments/methods" />
            <Stack.Screen name="payments/history" />
            <Stack.Screen name="billing" />
            <Stack.Screen name="settings/[section]" />
            <Stack.Screen name="places" />
            <Stack.Screen name="activity" />
            <Stack.Screen name="computers/index" />
            <Stack.Screen name="computers/pair" options={{ presentation: "fullScreenModal", animation: "fade" }} />
            <Stack.Screen name="learn/school" />
            <Stack.Screen name="auth/callback" options={{ animation: "fade" }} />
            {/* Study tools open over the chat as full-screen modals; closing returns to the conversation. */}
            {/* Personal edition: no classes; class / join / hand-in screens stay in the repo but nothing links to them. */}
            {["learn/review", "learn/quiz/[id]", "learn/notes/[id]", "learn/plan/[id]", "learn/set/[id]", "learn/grade/[id]"].map((name) => (
              <Stack.Screen key={name} name={name} options={{ presentation: "fullScreenModal", animation: "slide_from_bottom" }} />
            ))}
            <Stack.Screen name="scan" options={{ presentation: "fullScreenModal", animation: "slide_from_bottom" }} />
            <Stack.Screen name="learn/scan" options={{ presentation: "fullScreenModal", animation: "fade" }} />
            <Stack.Screen name="learn/capture/[token]" options={{ presentation: "fullScreenModal", animation: "fade", gestureEnabled: false }} />
          </Stack>
          </AppBoundary>
        ) : (
          <View style={{ flex: 1, backgroundColor: colors.bg }} />
        )}
        {booted ? <DrawerHost /> : null}
        <PhoneApprovalHost />
        {booted ? <PlaceBanner /> : null}
        <SpotlightHost />
        <ReportHost />
        <ToastHost />
        <NodeApprovalHost />
        {booted ? <WorkBanner /> : null}
        </View>
        </>
        </StripeRoot>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
