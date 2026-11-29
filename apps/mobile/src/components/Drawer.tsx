// The navigation drawer: the phone mirror of the web sidebar. Search, New chat, the destinations, workspaces, the chat
// history, and the account at the bottom. It opens from the header's menu button or a drag from the left edge of a
// top-level screen, follows the finger, and closes on a drag back, a tap outside, or the Android back button.
// Mounted once in the root layout (above the navigator), opened through lib/drawer.
import { Ionicons } from "@expo/vector-icons";
import { usePathname, useRouter } from "expo-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { BackHandler, PanResponder, Platform, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import Animated, { runOnJS, useAnimatedStyle, useSharedValue, withSpring, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { tr } from "@/i18n";
import { closeDrawer, openDrawer, useDrawerOpen } from "@/lib/drawer";
import { friendlyFirstName, plainPreview } from "@/lib/format";
import { DURATION, easeIn, REDUCED_MOTION, SPRING } from "@/lib/motion";
import { inboxCount, useStore } from "@/lib/store";
import { useOutboxCount } from "@/lib/trust/outboxStore";
import { loadWorkspaces, sortWorkspaces, useWorkspaces, wsEmoji } from "@/lib/workspaces";
import { pendingApprovalCount, useWork } from "@/lib/workStore";
import { colors, depth, font, height, isDark, radius, size, space, themed, weight } from "@/theme";
import { TavixLogo } from "./brand";
import { Badge, CHROME_MAX_SCALE, IconButton, MenuLabel, SearchField, type IconName, tap } from "./ui";

/** Top-level routes: where a drag from the left edge opens the drawer (pushed screens keep the iOS back swipe). */
const TOP = new Set(["/", "/sessions", "/calendar", "/inbox", "/settings", "/work", "/connections"]);
const EDGE = 20;

export function DrawerHost() {
  const open = useDrawerOpen();
  const { width: winW } = useWindowDimensions();
  const W = Math.min(320, Math.round(winW * 0.86));
  const [mounted, setMounted] = useState(false);
  const x = useSharedValue(-W); // the panel's translateX: -W closed, 0 open
  const pathname = usePathname();
  const signedIn = useStore((s) => s.signedIn);

  useEffect(() => {
    if (open) {
      setMounted(true);
      x.value = REDUCED_MOTION ? 0 : withSpring(0, SPRING.sheet);
    } else if (mounted) {
      if (REDUCED_MOTION) { x.value = -W; setMounted(false); return; }
      x.value = withTiming(-W, { duration: DURATION.base, easing: easeIn }, (fin) => { if (fin) runOnJS(setMounted)(false); });
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  useEffect(() => {
    if (!open || Platform.OS !== "android") return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => { closeDrawer(); return true; });
    return () => sub.remove();
  }, [open]);
  useEffect(() => { if (open) void loadWorkspaces(); }, [open]);

  const wRef = useRef(W);
  wRef.current = W;
  // Drag on the open panel (or the scrim): follows the finger to the left; past a third or a flick closes.
  const closePan = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponder: (_e, g) => g.dx < -8 && Math.abs(g.dx) > Math.abs(g.dy) * 1.5,
    onPanResponderMove: (_e, g) => { x.value = Math.max(-wRef.current, Math.min(0, g.dx)); },
    onPanResponderRelease: (_e, g) => {
      if (g.dx < -wRef.current / 3 || g.vx < -0.5) closeDrawer();
      else x.value = REDUCED_MOTION ? 0 : withSpring(0, SPRING.sheet);
    },
    onPanResponderTerminate: () => { x.value = REDUCED_MOTION ? 0 : withSpring(0, SPRING.sheet); },
  }), [x]);
  // Drag from the left edge of a top-level screen: the panel comes out under the finger.
  const openPan = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponder: (_e, g) => g.dx > 8 && Math.abs(g.dx) > Math.abs(g.dy) * 1.5,
    onPanResponderGrant: () => { setMounted(true); },
    onPanResponderMove: (_e, g) => { x.value = Math.max(-wRef.current, Math.min(0, -wRef.current + g.dx)); },
    onPanResponderRelease: (_e, g) => {
      if (g.dx > wRef.current / 3 || g.vx > 0.5) { tap(); openDrawer(); x.value = REDUCED_MOTION ? 0 : withSpring(0, SPRING.sheet); }
      else x.value = withTiming(-wRef.current, { duration: DURATION.base, easing: easeIn }, (fin) => { if (fin) runOnJS(setMounted)(false); });
    },
    onPanResponderTerminate: () => { x.value = withTiming(-wRef.current, { duration: DURATION.base }, (fin) => { if (fin) runOnJS(setMounted)(false); }); },
  }), [x]);

  const panel = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }] }));
  const scrim = useAnimatedStyle(() => ({ opacity: 1 + x.value / W }));
  if (!signedIn) return null;
  return (
    <>
      {!mounted && TOP.has(pathname) ? <View style={styles.edge} {...openPan.panHandlers} /> : null}
      {mounted ? (
        <View style={StyleSheet.absoluteFill} pointerEvents="box-none" testID="drawer">
          <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: colors.scrim }, scrim]} {...closePan.panHandlers}>
            <Pressable style={{ flex: 1 }} onPress={closeDrawer} accessibilityRole="button" accessibilityLabel="Close menu" testID="drawer-backdrop" />
          </Animated.View>
          <Animated.View style={[styles.panel, { width: W }, panel]} accessibilityViewIsModal onAccessibilityEscape={closeDrawer} {...closePan.panHandlers}>
            <DrawerContent pathname={pathname} />
          </Animated.View>
        </View>
      ) : null}
    </>
  );
}

function DrawerContent({ pathname }: { pathname: string }) {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const user = useStore((s) => s.user);
  const sessions = useStore((s) => s.sessions);
  const inbox = useStore(inboxCount);
  const inOrg = useWork((w) => !!w.org);
  const workBadge = useWork(pendingApprovalCount);
  const waiting = useOutboxCount();
  const workspaces = useWorkspaces((s) => s.list);
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const chats = useMemo(() => {
    const list = q ? sessions.filter((s) => `${s.title ?? ""} ${typeof s.preview === "string" ? s.preview : ""}`.toLowerCase().includes(q)) : sessions;
    return list.slice(0, q ? 40 : 30);
  }, [sessions, q]);
  const spaces = useMemo(() => sortWorkspaces((workspaces ?? []).filter((w) => !w.archived)).slice(0, 8), [workspaces]);
  const go = (path: string, tab = false) => () => {
    closeDrawer();
    if (tab) router.navigate(path as never); else router.push(path as never);
  };
  const name = user?.name?.trim() || friendlyFirstName(user?.name, user?.email) || "Account";
  const initial = (name || user?.email || "V").trim().charAt(0).toUpperCase();
  const openChat = pathname.startsWith("/session/") ? pathname.slice("/session/".length) : null;
  return (
    <View style={{ flex: 1, paddingTop: insets.top }}>
      <View style={styles.top}>
        <View style={{ flex: 1, paddingLeft: space(2) }}><TavixLogo size={15} /></View>
        <IconButton icon="create-outline" label="New chat" color={colors.text} onPress={go("/session/new")} testID="drawer-new-chat" />
      </View>
      <View style={{ paddingHorizontal: space(3), paddingBottom: space(2) }}>
        <SearchField value={query} onChangeText={setQuery} placeholder="Search chats" testID="drawer-search" />
      </View>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: space(2), paddingBottom: space(4) }} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" showsVerticalScrollIndicator={false}>
        {q ? null : (
          <>
            <Dest icon="sparkles-outline" label={tr("Home")} on={pathname === "/"} onPress={go("/", true)} testID="tab-home" />
            <Dest icon="chatbubbles-outline" label={tr("Chats")} on={pathname === "/sessions"} onPress={go("/sessions", true)} testID="tab-sessions" count={waiting} />
            <Dest icon="calendar-outline" label={tr("Calendar")} on={pathname === "/calendar"} onPress={go("/calendar", true)} testID="tab-calendar" />
            <Dest icon="file-tray-outline" label={tr("Inbox")} on={pathname === "/inbox"} onPress={go("/inbox", true)} testID="tab-inbox" count={inbox} />
            {inOrg ? <Dest icon="briefcase-outline" label={tr("Work")} on={pathname.startsWith("/work")} onPress={go("/work", true)} testID="tab-work" count={workBadge} /> : null}
            <Dest icon="git-network-outline" label={tr("Connections")} on={pathname === "/connections"} onPress={go("/connections", true)} testID="tab-connections" />
            {spaces.length ? (
              <>
                <MenuLabel>Workspaces</MenuLabel>
                {spaces.map((w) => (
                  <Pressable key={w.id} onPress={go(`/w/${w.id}`)} accessibilityRole="button" accessibilityLabel={w.name} testID={`drawer-ws-${w.id}`}
                    style={({ pressed }) => [styles.item, (pressed || pathname === `/w/${w.id}`) && styles.itemOn]}>
                    <Text style={styles.emoji} accessible={false}>{wsEmoji(w)}</Text>
                    <Text style={styles.itemText} numberOfLines={1} maxFontSizeMultiplier={CHROME_MAX_SCALE}>{w.name}</Text>
                  </Pressable>
                ))}
              </>
            ) : null}
          </>
        )}
        <MenuLabel>{q ? "Chats" : "Recent"}</MenuLabel>
        {chats.length ? chats.map((s, i) => (
          <Pressable key={s.id} onPress={go(`/session/${s.id}`)} accessibilityRole="button" accessibilityLabel={s.title || "Untitled chat"} testID={`drawer-chat-${i}`}
            style={({ pressed }) => [styles.item, styles.chat, (pressed || openChat === s.id) && styles.itemOn]}>
            <Text style={[styles.itemText, { fontWeight: weight.regular }]} numberOfLines={1} maxFontSizeMultiplier={CHROME_MAX_SCALE}>{s.title || (typeof s.preview === "string" ? plainPreview(s.preview) : "") || "Untitled chat"}</Text>
          </Pressable>
        )) : <Text style={styles.none}>{q ? "No chats match." : "Your chats will show up here."}</Text>}
        {!q && sessions.length > chats.length ? (
          <Pressable onPress={go("/sessions", true)} accessibilityRole="button" style={({ pressed }) => [styles.item, styles.chat, pressed && styles.itemOn]} testID="drawer-all-chats">
            <Text style={[styles.itemText, { color: colors.textDim }]}>All chats</Text>
          </Pressable>
        ) : null}
      </ScrollView>
      <Pressable onPress={go("/settings", true)} accessibilityRole="button" accessibilityLabel={`${name}. ${tr("Settings")}`} testID="tab-settings"
        style={({ pressed }) => [styles.account, { paddingBottom: Math.max(insets.bottom, space(3)) }, pressed && { backgroundColor: colors.hover }]}>
        <View style={styles.avatar}><Text style={styles.avatarText} maxFontSizeMultiplier={1}>{initial}</Text></View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={styles.accountName} numberOfLines={1} maxFontSizeMultiplier={CHROME_MAX_SCALE}>{name}</Text>
          {user?.email && user.email !== name ? <Text style={styles.accountMail} numberOfLines={1} maxFontSizeMultiplier={CHROME_MAX_SCALE}>{user.email}</Text> : null}
        </View>
        <Ionicons name="settings-outline" size={20} color={colors.textDim} accessible={false} />
      </Pressable>
    </View>
  );
}

function Dest({ icon, label, on, onPress, testID, count = 0 }: { icon: IconName; label: string; on: boolean; onPress: () => void; testID: string; count?: number }) {
  return (
    <Pressable onPress={() => { tap(); onPress(); }} accessibilityRole="button" accessibilityLabel={count ? `${label}, ${count}` : label} accessibilityState={{ selected: on }} testID={testID}
      style={({ pressed }) => [styles.item, (pressed || on) && styles.itemOn]}>
      <Ionicons name={icon} size={20} color={on ? colors.text : colors.textDim} accessible={false} />
      <Text style={[styles.itemText, on && { color: colors.text }]} numberOfLines={1} maxFontSizeMultiplier={CHROME_MAX_SCALE}>{label}</Text>
      <Badge n={count} />
    </Pressable>
  );
}

const styles = themed(() => StyleSheet.create({
  edge: { position: "absolute", left: 0, top: 96, bottom: 120, width: EDGE },
  panel: { position: "absolute", left: 0, top: 0, bottom: 0, backgroundColor: isDark ? colors.surface : colors.float, borderTopRightRadius: radius.xl, borderBottomRightRadius: radius.xl, overflow: "hidden", ...(depth.e3 as object), borderLeftWidth: 0 },
  top: { flexDirection: "row", alignItems: "center", minHeight: height.lg, paddingHorizontal: space(2), marginBottom: space(1) },
  item: { flexDirection: "row", alignItems: "center", gap: space(3), minHeight: height.lg, paddingHorizontal: space(3), borderRadius: radius.sm },
  itemOn: { backgroundColor: colors.hover },
  itemText: { flex: 1, minWidth: 0, fontSize: size.read, lineHeight: 20, fontWeight: weight.medium, color: colors.text, fontFamily: font.text, letterSpacing: -0.1 },
  chat: { minHeight: 40 },
  emoji: { width: 20, textAlign: "center", fontSize: size.input },
  none: { fontSize: size.label, lineHeight: 18, color: colors.textFaint, fontFamily: font.text, paddingHorizontal: space(3), paddingVertical: space(2) },
  account: { flexDirection: "row", alignItems: "center", gap: space(3), paddingHorizontal: space(4), paddingTop: space(3), borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  avatar: { width: 32, height: 32, borderRadius: 16, backgroundColor: colors.fill, alignItems: "center", justifyContent: "center" },
  avatarText: { fontSize: size.ui, fontWeight: weight.semibold, color: colors.fillFg, fontFamily: font.text },
  accountName: { fontSize: size.ui, lineHeight: 20, fontWeight: weight.medium, color: colors.text, fontFamily: font.text },
  accountMail: { fontSize: size.caption, lineHeight: 16, color: colors.textDim, fontFamily: font.text },
}));
