// The app's two headers, one look (44 px bar, 36 px icon buttons, a 16/600 centred title, a hairline once content
// scrolls under it):
//   TabHeader: top-level screens. Drawer button on the left, actions on the right (New chat by default); the small
//     title fades in once the page's large title has scrolled away (pass `scrolled` from `useScrolled()`).
//   ScreenHeader: pushed screens. Back chevron on the left.
import { Ionicons } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import { type ReactNode, useEffect } from "react";
import { I18nManager, StyleSheet, Text, View } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { DURATION, REDUCED_MOTION } from "@/lib/motion";
import { openDrawer } from "@/lib/drawer";
import { colors, font, height, radius, size, space, themed, weight } from "@/theme";
import { CHROME_MAX_SCALE, IconButton, Press, hitSlopFor } from "./ui";

function Bar({ left, title, titleNode, right, scrolled = true, showTitle = true, testID, surface }: { left: ReactNode; title?: string; titleNode?: ReactNode; right?: ReactNode; scrolled?: boolean; showTitle?: boolean; testID?: string; surface?: string }) {
  const insets = useSafeAreaInsets();
  const line = useSharedValue(scrolled ? 1 : 0);
  const shown = useSharedValue(showTitle ? 1 : 0);
  useEffect(() => { line.value = REDUCED_MOTION ? (scrolled ? 1 : 0) : withTiming(scrolled ? 1 : 0, { duration: DURATION.base }); }, [scrolled, line]);
  useEffect(() => { shown.value = REDUCED_MOTION ? (showTitle ? 1 : 0) : withTiming(showTitle ? 1 : 0, { duration: DURATION.base }); }, [showTitle, shown]);
  const lineStyle = useAnimatedStyle(() => ({ opacity: line.value }));
  const titleStyle = useAnimatedStyle(() => ({ opacity: shown.value, transform: [{ translateY: (1 - shown.value) * 4 }] }));
  return (
    <View style={[styles.header, { paddingTop: insets.top }, surface ? { backgroundColor: surface } : null]} testID={testID}>
      <View style={styles.bar}>
        <View style={styles.side}>{left}</View>
        <Animated.View style={[styles.mid, titleStyle]} accessibilityElementsHidden={!showTitle} importantForAccessibility={showTitle ? "auto" : "no-hide-descendants"}>
          {titleNode ?? (title ? <Text style={styles.title} numberOfLines={1} accessibilityRole="header" maxFontSizeMultiplier={CHROME_MAX_SCALE}>{title}</Text> : null)}
        </Animated.View>
        <View style={[styles.side, { justifyContent: "flex-end" }]}>{right}</View>
      </View>
      <Animated.View pointerEvents="none" style={[styles.line, lineStyle]} />
    </View>
  );
}

/** The drawer button (two bars, like the web sidebar toggle). */
export function DrawerButton() {
  return (
    <Press onPress={openDrawer} testID="open-drawer" accessibilityLabel="Menu" accessibilityHint="Opens chats, pages and your account" hitSlop={hitSlopFor(36)} scale={0.92} style={styles.iconBtn}>
      <View style={{ gap: 5 }}>
        <View style={{ width: 18, height: 2, borderRadius: 1, backgroundColor: colors.text }} />
        <View style={{ width: 12, height: 2, borderRadius: 1, backgroundColor: colors.text }} />
      </View>
    </Press>
  );
}

/** New chat (the pencil on the right of top-level headers). */
export function NewChatButton({ testID = "new-session" }: { testID?: string }) {
  const router = useRouter();
  return <IconButton icon="create-outline" label="New chat" color={colors.text} onPress={() => router.push("/session/new")} testID={testID} />;
}

/** Header of a top-level screen: drawer button, title (shown once `scrolled`, or always when no large title is used), actions. */
export function TabHeader({ title, titleNode, right, scrolled, largeTitle = true, surface }: {
  title?: string; /** A custom centre (the chat title with its badges). */ titleNode?: ReactNode;
  /** Right-side actions; defaults to New chat. Pass `null` for none. */ right?: ReactNode;
  /** From `useScrolled()`: shows the hairline, and the small title when the page has a large one. */ scrolled?: boolean;
  /** The page shows a large `PageTitle` in its content (the small title waits until it scrolls away). */ largeTitle?: boolean;
  /** The bar's colour when the screen is not on the canvas (the chat is paper). */ surface?: string;
}) {
  return <Bar left={<DrawerButton />} title={title} titleNode={titleNode} right={right === undefined ? <NewChatButton /> : right} scrolled={!!scrolled} showTitle={!largeTitle || !!scrolled} testID="tab-header" surface={surface} />;
}

/** Back chevron + a centred title for pushed (non-tab) screens, like an iOS navigation bar. */
export function ScreenHeader({ title, right, fallback = "/settings", scrolled = true, largeTitle = false, backTestID = "screen-back", surface }: {
  title: string; right?: ReactNode; fallback?: "/settings" | "/inbox" | "/sessions" | "/"; scrolled?: boolean;
  /** The page shows a large `PageTitle` in its content: the small title fades in once that has scrolled away. */ largeTitle?: boolean; backTestID?: string; surface?: string;
}) {
  const router = useRouter();
  return (
    <Bar scrolled={scrolled} showTitle={!largeTitle || scrolled} title={title} right={right} surface={surface}
      left={(
        <Press onPress={() => (router.canGoBack() ? router.back() : router.replace(fallback))} hitSlop={hitSlopFor(36)} testID={backTestID} accessibilityLabel="Back" scale={0.92} style={styles.iconBtn}>
          <Ionicons name="chevron-back" size={24} color={colors.text} style={I18nManager.isRTL ? { transform: [{ scaleX: -1 }] } : undefined} />
        </Press>
      )} />
  );
}

const styles = themed(() => StyleSheet.create({
  header: { backgroundColor: colors.bg, zIndex: 2 },
  bar: { flexDirection: "row", alignItems: "center", minHeight: height.lg, paddingHorizontal: space(2), gap: space(1) },
  side: { minWidth: 76, flexDirection: "row", alignItems: "center", gap: space(1) },
  mid: { flex: 1, minWidth: 0, alignItems: "center", justifyContent: "center" },
  title: { fontSize: size.input, fontWeight: weight.semibold, letterSpacing: -0.2, color: colors.text, fontFamily: font.text, textAlign: "center" },
  iconBtn: { width: 36, height: 36, borderRadius: radius.full, alignItems: "center", justifyContent: "center" },
  line: { height: StyleSheet.hairlineWidth, backgroundColor: colors.border },
}));
