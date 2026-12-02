// The one set of primitives every screen is built from (docs/design/SYSTEM.md; the phone mirror of
// packages/ui/src/styles/system.css). Button, IconButton, Chip, FilterChip, Segmented, Card / Row (grouped rows), Tile,
// IconTile, Field, Select, Pill (the status badge), Badge (a count), Toggle, Sheet, Menu, Skeleton, Empty, PageTitle.
// A second look for the same kind of thing is a bug: change it here, not in a screen.
import { Ionicons } from "@expo/vector-icons";
import { haptics } from "@/lib/haptics";
import { Children, type ComponentProps, Fragment, isValidElement, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { AccessibilityInfo, Alert, ActivityIndicator, Keyboard, Modal, PanResponder, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View, type AccessibilityRole, type StyleProp, type TextInputProps, type TextStyle, type ViewStyle } from "react-native";
import Animated, { cancelAnimation, interpolateColor, runOnJS, type SharedValue, useAnimatedProps, useAnimatedStyle, useSharedValue, withDelay, withRepeat, withSequence, withSpring, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Path } from "react-native-svg";
import { DURATION, easeIn, easeOut, REDUCED_MOTION, SPRING, staggerDelay } from "@/lib/motion";
import { dismissOrClose, sheetLayout, useKeyboardInset } from "@/lib/useKeyboardInset";
import { colors, depth, font, height, isDark, motionScale, radius, size, space, type, themed, weight } from "@/theme";
import { Glyph, type GlyphName, tint } from "./Glyph";
import { useScreenFocused } from "@/lib/screenFocus";

export type IconName = ComponentProps<typeof Ionicons>["name"];

export const tap = () => haptics.tap();
/** Haptics for the moments that matter: send (light impact), approve (success), deny/error (warning). One toggle: lib/haptics. */
export const haptic = { send: haptics.send, success: haptics.success, warn: haptics.warn };
/** The arriving curve (`--ease-out`). */
export const ease = easeOut;

// ---- Accessibility (shared, so every screen gets it) ----
/** Apple/Google minimum touch target. Controls drawn smaller grow their hit area to this with hitSlop. */
export const MIN_HIT = 44;
/** Slop per side that lifts a control of `size` px to MIN_HIT. */
export const hitSlopFor = (size: number) => Math.max(0, Math.ceil((MIN_HIT - size) / 2));
/**
 * Dynamic Type: body text scales freely. Fixed-size chrome (pills, badges, segmented labels, tab labels) stops at this
 * multiplier so it cannot burst its container; containers use minHeight so they grow with the text up to that cap.
 */
export const CHROME_MAX_SCALE = 1.4;
/** A segment's role: iOS has no radio trait (RN fakes one as a generic element valued "radio button"), so segments are
 *  buttons with the selected trait there, like UISegmentedControl; Android/web keep radio (iOS QA r2). */
const SEGMENT_ROLE = Platform.OS === "ios" ? "button" : "radio";
/** Large titles stop growing here (at the biggest Dynamic Type sizes a 28 pt title breaks mid-word); body text keeps scaling. */
export const TITLE_MAX_SCALE = 1.3;
/** Join label parts for a screen reader ("Title. Subtitle"). */
export const speak = (...parts: Array<string | null | undefined | false>) => parts.filter(Boolean).join(". ");

/** Pressable with the system press: scale 0.96 (0.9 for round icon controls), 120 ms in, a soft spring back. */
const ACTIVATE = [{ name: "activate" as const }];
const ACTIVATE_LONG = [{ name: "activate" as const }, { name: "longpress" as const }];

export function Press({ onPress, onLongPress, children, style, disabled, testID, accessibilityLabel, accessibilityHint, role = "button", selected, busy, haptic: h = true, hitSlop, dim = true, scale = motionScale.pressScale, expanded, checked }: {
  onPress?: () => void; onLongPress?: () => void; children: ReactNode; style?: StyleProp<ViewStyle>; disabled?: boolean; testID?: string; accessibilityLabel?: string; haptic?: boolean; hitSlop?: number;
  /** What happens on activation, when the label alone doesn't say. */ accessibilityHint?: string; role?: AccessibilityRole; selected?: boolean; busy?: boolean;
  /** Fade when disabled (off for buttons that draw their own disabled look). */ dim?: boolean;
  /** Pressed scale. */ scale?: number; expanded?: boolean; checked?: boolean;
}) {
  const s = useSharedValue(1);
  const a = useAnimatedStyle(() => ({ transform: [{ scale: s.value }] }));
  const { outer, inner } = splitLayout(style);
  return (
    <Pressable
      style={outer}
      testID={testID}
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={accessibilityHint}
      accessibilityRole={role}
      accessibilityState={{ disabled: !!disabled, selected, busy, expanded, checked }}
      // VoiceOver / Switch Control / Full Keyboard Access activate the control directly instead of a synthesized tap at
      // its centre, which a parent gesture (a swipeable chat row) could swallow (iOS QA r2: chat rows ignored AX press).
      accessibilityActions={onPress && !disabled ? (onLongPress ? ACTIVATE_LONG : ACTIVATE) : undefined}
      onAccessibilityAction={onPress && !disabled ? (e) => { if (e.nativeEvent.actionName === "activate") onPress(); else if (e.nativeEvent.actionName === "longpress") onLongPress?.(); } : undefined}
      disabled={disabled}
      hitSlop={hitSlop}
      onPressIn={() => { if (!REDUCED_MOTION) s.value = withTiming(scale, { duration: DURATION.fast, easing: easeOut }); }}
      onPressOut={() => { if (!REDUCED_MOTION) s.value = withSpring(1, SPRING.press); }}
      onPress={() => { if (h) tap(); onPress?.(); }}
      onLongPress={onLongPress}
    >
      <Animated.View style={[inner, a, disabled && dim && { opacity: 0.45 }]}>{children}</Animated.View>
    </Pressable>
  );
}

// How a Press sits in its parent (flex, alignSelf, margins, width) belongs on the Pressable, so `flex: 1` or
// `alignSelf: "stretch"` on a button works; the look (background, radius, padding, height) stays on the inner view.
const OUTER_KEYS = new Set(["flex", "flexGrow", "flexShrink", "flexBasis", "alignSelf", "width", "minWidth", "maxWidth",
  "margin", "marginTop", "marginBottom", "marginLeft", "marginRight", "marginHorizontal", "marginVertical", "position", "top", "left", "right", "bottom"]);
function splitLayout(style: StyleProp<ViewStyle>): { outer: ViewStyle; inner: ViewStyle } {
  const flat = (StyleSheet.flatten(style) ?? {}) as Record<string, unknown>;
  const outer: Record<string, unknown> = {}, inner: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(flat)) (OUTER_KEYS.has(k) ? outer : inner)[k] = v;
  if ("width" in outer) inner.width = "100%";
  if (outer.flex !== undefined || outer.flexGrow !== undefined || outer.alignSelf === "stretch") inner.alignSelf = "stretch";
  return { outer: outer as ViewStyle, inner: inner as ViewStyle };
}

/**
 * Button: a capsule. Primary = ink (one per view), secondary = soft fill, ghost = accent text, danger = soft red.
 * Green is never a button: the older `go` kind draws the ink primary.
 * Sizes: `lg` 44 (main actions, the default), `md` 36 (inside cards and rows), `sm` 32 (dense rows; the hit area stays 44).
 */
export type ButtonKind = "primary" | "secondary" | "ghost" | "danger" | "go";
export type ButtonSize = "sm" | "md" | "lg";
export function Button({ title, onPress, kind = "primary", icon, leading, busy, disabled, testID, style, small, size: sz, hint }: {
  title: string; onPress?: () => void; kind?: ButtonKind; icon?: IconName; /** A custom mark (e.g. a provider logo) shown instead of `icon`. */ leading?: ReactNode; busy?: boolean; disabled?: boolean; testID?: string; style?: StyleProp<ViewStyle>;
  /** Same as `size="md"` (older prop). */ small?: boolean; size?: ButtonSize; hint?: string;
}) {
  const z: ButtonSize = sz ?? (small ? "md" : "lg");
  const filled = kind === "primary" || kind === "go";
  const bg = filled ? colors.fill : kind === "danger" ? colors.dangerSoft : kind === "secondary" ? colors.hover : "transparent";
  const fg = filled ? colors.fillFg : kind === "danger" ? colors.dangerText : kind === "ghost" ? colors.accentStrong : colors.text;
  const h = z === "lg" ? height.lg : z === "md" ? height.md : height.chip;
  return (
    <Press onPress={onPress} disabled={disabled || busy} busy={busy} testID={testID} accessibilityLabel={title} accessibilityHint={hint} dim={!busy} hitSlop={hitSlopFor(h)}
      style={[styles.btn, z === "md" && styles.btnMd, z === "sm" && styles.btnSm, { backgroundColor: bg }, style]}>
      {busy ? <ActivityIndicator color={fg} accessibilityLabel="Working" /> : (
        <View style={styles.row}>
          {leading ? <View style={{ marginRight: 8 }}>{leading}</View> : null}
          {icon && !leading ? <Ionicons name={icon} size={z === "lg" ? 18 : 16} color={fg} style={{ marginRight: z === "sm" ? 6 : 8 }} /> : null}
          <Text style={[styles.btnText, z === "md" && { fontSize: size.ui }, z === "sm" && { fontSize: size.label }, { color: fg }]} numberOfLines={2} maxFontSizeMultiplier={CHROME_MAX_SCALE}>{title}</Text>
        </View>
      )}
    </Press>
  );
}

/** Icon button: a quiet round control (36 by default, 28 dense) with a 44 px hit area. Pass `bg` for a filled one. */
export function IconButton({ icon, glyph, onPress, label, testID, size: sz = 36, color = colors.textDim, bg = "transparent", disabled, iconSize, hint, active }: {
  icon?: IconName; /** A line glyph instead of an Ionicon. */ glyph?: GlyphName; onPress?: () => void; label: string; testID?: string; size?: number; color?: string; bg?: string; disabled?: boolean; iconSize?: number; hint?: string;
  /** Older prop: every icon button is round. */ round?: boolean; /** Lit (open or on). */ active?: boolean;
}) {
  const is = iconSize ?? (sz <= 28 ? 16 : sz >= 36 ? 20 : 18);
  const c = active ? colors.text : color;
  return (
    <Press onPress={onPress} testID={testID} accessibilityLabel={label} accessibilityHint={hint} disabled={disabled} hitSlop={hitSlopFor(sz)} scale={motionScale.pressScaleRound} expanded={active}
      style={{ width: sz, height: sz, borderRadius: sz / 2, backgroundColor: active && bg === "transparent" ? colors.hover : bg, alignItems: "center", justifyContent: "center" }}>
      {glyph ? <Glyph name={glyph} size={is} color={c} /> : <Ionicons name={icon ?? "ellipse-outline"} size={is} color={c} accessible={false} />}
    </Press>
  );
}

/**
 * Chip: a quiet labelled capsule that opens a sheet or toggles (composer options). 32 high, 13 px text,
 * an optional 16 px icon and a caret when it opens something. `on` lights it in the accent tint; `tone="warn"` in amber.
 */
export function Chip({ label, icon, leading, onPress, on, caret, busy, tone, testID, textTestID, accessibilityLabel, maxWidth, disabled, open }: {
  label?: string; icon?: IconName; leading?: ReactNode; onPress?: () => void; on?: boolean; caret?: boolean; busy?: boolean; tone?: "warn"; testID?: string; textTestID?: string; accessibilityLabel?: string; maxWidth?: number; disabled?: boolean; open?: boolean;
}) {
  const fg = tone === "warn" ? colors.warnText : on ? colors.accentStrong : open ? colors.text : colors.textDim;
  const bg = tone === "warn" ? colors.warnSoft : on ? colors.accentSoft : open ? colors.hover : "transparent";
  return (
    <Press onPress={onPress} disabled={disabled} testID={testID} accessibilityLabel={accessibilityLabel ?? label} selected={on} expanded={caret ? !!open : undefined} hitSlop={hitSlopFor(height.chip)}
      style={[styles.chip, { backgroundColor: bg }, !label && { paddingHorizontal: 8 }, maxWidth ? { maxWidth } : null]}>
      {busy ? <ActivityIndicator size="small" color={fg} style={{ transform: [{ scale: 0.6 }], width: 16, height: 16 }} />
        : leading ?? (icon ? <Ionicons name={icon} size={16} color={fg} accessible={false} /> : null)}
      {label ? <Text style={[styles.chipText, { color: fg }]} numberOfLines={1} testID={textTestID} maxFontSizeMultiplier={CHROME_MAX_SCALE}>{label}</Text> : null}
      {caret ? <Ionicons name="chevron-down" size={12} color={fg} style={{ opacity: 0.6, marginLeft: -1 }} accessible={false} /> : null}
    </Press>
  );
}

/** Filter chip in a row (Files, Connections, Activity): a soft fill at rest, the accent tint when picked. */
export function FilterChip({ label, selected, onPress, testID, icon, count }: { label: string; selected?: boolean; onPress?: () => void; testID?: string; icon?: IconName; count?: number }) {
  const fg = selected ? colors.accentStrong : colors.text;
  return (
    <Press onPress={onPress} testID={testID} accessibilityLabel={label} selected={!!selected} hitSlop={hitSlopFor(height.chip)}
      style={[styles.filterChip, selected ? { backgroundColor: colors.accentSoft } : null]}>
      {icon ? <Ionicons name={icon} size={14} color={fg} accessible={false} /> : null}
      <Text style={[styles.chipText, { color: fg }]} numberOfLines={1} maxFontSizeMultiplier={CHROME_MAX_SCALE}>{label}</Text>
      {count ? <Text style={[styles.chipText, { color: fg, opacity: 0.7, fontVariant: ["tabular-nums"] }]}>{count}</Text> : null}
    </Press>
  );
}

/** A horizontal row of filter chips that scrolls when it does not fit. */
export function FilterRow({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return <ScrollView horizontal showsHorizontalScrollIndicator={false} style={[{ flexGrow: 0 }, style]} contentContainerStyle={{ gap: space(2), paddingHorizontal: space(4) }} keyboardShouldPersistTaps="handled">{children}</ScrollView>;
}

/**
 * Card: paper on the canvas, 20 px corners, level-1 depth instead of a border, 16 px padding. With only `Row`s inside it
 * is a grouped list (iOS Settings): 52 px rows and an inset hairline between them that starts after the icon.
 * `raised` uses the floating surface.
 */
export function Card({ children, style, testID, raised }: { children: ReactNode; style?: StyleProp<ViewStyle>; testID?: string; raised?: boolean }) {
  const items: Array<{ key: string; node: ReactNode; row: boolean; icon: boolean }> = [];
  // toArray keys follow each child's slot (nulls included), so a row appearing or going never remounts its neighbours.
  const walk = (n: ReactNode, path: string) => Children.toArray(n).forEach((c, i) => {
    const k = isValidElement(c) ? String(c.key ?? i) : String(i);
    if (isValidElement(c) && c.type === Fragment) { walk((c.props as { children?: ReactNode }).children, `${path}${k}/`); return; }
    const row = isValidElement(c) && c.type === Row;
    items.push({ key: `${path}${k}`, node: c, row, icon: row && !!(c.props as { icon?: unknown; glyph?: unknown }).icon || row && !!(c.props as { glyph?: unknown }).glyph });
  });
  walk(children, "");
  const grouped = items.length > 0 && items.every((it) => it.row);
  return (
    <View testID={testID} style={[styles.card, grouped && styles.cardGroup, raised && { backgroundColor: colors.float }, style]}>
      {items.map((it, i) => (
        <Fragment key={it.key}>
          {it.row && items[i - 1]?.row ? <View style={[styles.rowSep, !it.icon && { marginLeft: 0 }]} /> : null}
          {it.node}
        </Fragment>
      ))}
    </View>
  );
}
/** A grouped list of `Row`s (same as a Card that holds only rows). */
export const Group = Card;

/**
 * Icon tile: the small rounded square that carries a glyph in rows, cards and steps. 32 (10 px corners) by default,
 * 24 (8) small, 44 (14) large. Accent-tinted; muted for empty states, its own tint when a colour is passed (danger rows).
 */
export function IconTile({ icon, glyph, size: sz = 32, color = colors.text, iconSize, style }: { icon?: IconName; glyph?: GlyphName; size?: number; color?: string; iconSize?: number; style?: StyleProp<ViewStyle> }) {
  const is = iconSize ?? (sz <= 24 ? 14 : sz >= 44 ? 22 : 18);
  const fg = color === colors.text ? colors.accentStrong : color;
  const bg = color === colors.text ? colors.accentSoft : color === colors.textDim ? colors.hover : tint(color, 0.1);
  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      style={[{ width: sz, height: sz, borderRadius: sz <= 24 ? radius.xs : sz >= 44 ? radius.field : radius.sm, alignItems: "center", justifyContent: "center", backgroundColor: bg }, style]}>
      {glyph ? <Glyph name={glyph} size={is} color={fg} /> : <Ionicons name={icon ?? "ellipse-outline"} size={is} color={fg} accessible={false} />}
    </View>
  );
}

/**
 * Tile: one tappable card row (starters, Home shortcuts): an icon tile, a title and a quiet line under it, and on the
 * right a check (`done`), an accent dot (`dot`, needs you) or a chevron when it opens something.
 */
export function Tile({ glyph, title, subtitle, onPress, testID, done, dot, right, disabled, busy }: {
  glyph: GlyphName; title: string; subtitle?: string | null; onPress?: () => void; testID?: string; done?: boolean; dot?: boolean; right?: ReactNode; disabled?: boolean; busy?: boolean;
}) {
  const body = (
    <View style={styles.tile}>
      <IconTile glyph={glyph} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={styles.tileTitle} numberOfLines={2}>{title}</Text>
        {subtitle ? <Text style={styles.tileSub} numberOfLines={2}>{subtitle}</Text> : null}
      </View>
      {right ?? (busy ? <ActivityIndicator color={colors.textDim} />
        : done ? <Glyph name="check" size={16} color={colors.success} stroke={2.4} />
        : dot ? <View style={styles.tileDot} />
        : onPress ? <Glyph name="chevron" size={14} color={colors.placeholder} stroke={2} /> : null)}
    </View>
  );
  return onPress ? <Press onPress={onPress} disabled={disabled} busy={busy} testID={testID} accessibilityLabel={speak(title, subtitle)}>{body}</Press> : <View testID={testID} accessible accessibilityLabel={speak(title, subtitle)}>{body}</View>;
}

/** Section label above a group or a card grid (13 px, muted; 32 above, 8 below), in line with the rows under it. */
export function SectionTitle({ children, right }: { children: string; right?: ReactNode }) {
  return (
    // Dynamic Type (iOS QA r2): a section header never outgrows the page title (same cap), and the row wraps instead of
    // pushing its right-hand link off screen.
    <View style={[styles.row, { justifyContent: "space-between", flexWrap: "wrap", columnGap: space(3), marginTop: space(8), marginBottom: space(2), paddingHorizontal: space(4), minHeight: 20 }]}>
      <Text style={[styles.section, { flexShrink: 1 }]} accessibilityRole="header" maxFontSizeMultiplier={TITLE_MAX_SCALE}>{children}</Text>
      {right}
    </View>
  );
}

/** Large page title with an optional one-line lead: the top of every settings-like page (iOS large title). */
export function PageTitle({ title, lead, right, testID }: { title: string; lead?: string | null; right?: ReactNode; testID?: string }) {
  return (
    <View style={{ paddingTop: space(2), paddingBottom: space(2) }}>
      <View style={[styles.row, { justifyContent: "space-between", gap: space(3) }]}>
        <Text style={[type.title, { flexShrink: 1 }]} accessibilityRole="header" maxFontSizeMultiplier={TITLE_MAX_SCALE} testID={testID}>{title}</Text>
        {right}
      </View>
      {lead ? <Text style={[type.body, { color: colors.textDim, marginTop: 6 }]}>{lead}</Text> : null}
    </View>
  );
}

/** Text field: 44 high, 14 px corners, a soft fill that turns to paper with an accent edge and a soft ring on focus. 16 px text so iOS never zooms. */
export function Field(props: TextInputProps & { label?: string; testID?: string; help?: string | null; error?: string | null }) {
  const { label, style, help, error, ...rest } = props;
  const [focus, setFocus] = useState(false);
  return (
    <View style={{ marginBottom: space(3) }}>
      {label ? <Text style={styles.label} accessible={false}>{label}</Text> : null}
      <View style={[styles.inputRing, focus && { borderColor: error ? colors.dangerSoft : colors.accentSoft }]}>
        <TextInput
          accessibilityLabel={label ?? props.placeholder}
          placeholderTextColor={colors.placeholder}
          selectionColor={colors.accent}
          autoCapitalize="none"
          autoCorrect={false}
          {...rest}
          onFocus={(e) => { setFocus(true); rest.onFocus?.(e); }}
          onBlur={(e) => { setFocus(false); rest.onBlur?.(e); }}
          style={[styles.input, focus && { backgroundColor: colors.surface, borderColor: colors.accent }, error ? { borderColor: colors.danger } : null, rest.multiline ? { minHeight: 96, paddingTop: 10, textAlignVertical: "top" } : null, style]}
        />
      </View>
      {error ? <Text style={[styles.help, { color: colors.dangerText }]} accessibilityLiveRegion="polite">{error}</Text> : help ? <Text style={styles.help}>{help}</Text> : null}
    </View>
  );
}
/** A bare input with the field look (no label, no margin). */
export const Input = Field;

/** Search field: a soft-filled capsule, the icon inside. */
export function SearchField({ value, onChangeText, placeholder = "Search", testID, autoFocus, onSubmitEditing, style }: { value: string; onChangeText: (t: string) => void; placeholder?: string; testID?: string; autoFocus?: boolean; onSubmitEditing?: () => void; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[styles.search, style]}>
      <Glyph name="search" size={16} color={colors.textDim} />
      <TextInput value={value} onChangeText={onChangeText} placeholder={placeholder} placeholderTextColor={colors.textFaint} selectionColor={colors.accent} autoCapitalize="none" autoCorrect={false} autoFocus={autoFocus}
        returnKeyType="search" onSubmitEditing={onSubmitEditing} accessibilityLabel={placeholder} testID={testID} clearButtonMode="while-editing"
        style={[styles.searchInput, Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : null]} />
      {value && Platform.OS !== "ios" ? <Pressable onPress={() => onChangeText("")} hitSlop={12} accessibilityRole="button" accessibilityLabel="Clear"><Ionicons name="close-circle" size={16} color={colors.placeholder} /></Pressable> : null}
    </View>
  );
}

/**
 * Status badge (the web `.badge`): 22 high, fully round, 12 px. Neutral by default; colour only when it means
 * something. Never colour alone: warn / bad carry an icon, ok a dot, busy a spinner.
 */
export function Pill({ label, tone = "dim", icon, testID }: { label: string; tone?: "dim" | "ok" | "warn" | "busy" | "bad" | "accent"; icon?: IconName; testID?: string }) {
  const fg = tone === "ok" ? colors.successText : tone === "warn" ? colors.warnText : tone === "bad" ? colors.dangerText : tone === "accent" ? colors.accentStrong : colors.textDim;
  const toneIcon: IconName | undefined = icon ?? (tone === "warn" ? "alert-circle" : tone === "bad" ? "close-circle" : undefined);
  const bg = tone === "ok" ? colors.successSoft : tone === "warn" ? colors.warnSoft : tone === "bad" ? colors.dangerSoft : tone === "accent" ? colors.accentSoft : colors.hover;
  return (
    <View accessible accessibilityLabel={label} style={[styles.pill, { backgroundColor: bg }]}>
      {tone === "busy" ? <ActivityIndicator size="small" color={fg} style={{ transform: [{ scale: 0.55 }], marginLeft: -6, marginRight: -2 }} />
        : tone === "ok" ? <View style={[styles.dot, { backgroundColor: colors.success }]} />
        : toneIcon ? <Ionicons name={toneIcon} size={12} color={fg} style={{ marginRight: 4 }} /> : null}
      <Text testID={testID} style={{ color: fg, fontSize: size.caption, fontWeight: weight.semibold, fontFamily: font.text }} numberOfLines={1} maxFontSizeMultiplier={CHROME_MAX_SCALE}>{label}</Text>
    </View>
  );
}
/** The status badge under its system name. */
export const StatusBadge = Pill;

/** A count on an icon or a row. */
export function Badge({ n }: { n: number }) {
  if (!n) return null;
  return <View style={styles.badge} accessible accessibilityLabel={`${n} new`}><Text style={styles.badgeText} maxFontSizeMultiplier={CHROME_MAX_SCALE}>{n > 99 ? "99+" : n}</Text></View>;
}

/** A 6 px status dot: green only for connected / done, amber for needs attention, neutral otherwise. */
export function Dot({ tone = "off", size: sz = 8 }: { tone?: "on" | "warn" | "bad" | "off" | "accent"; size?: number }) {
  return <View style={{ width: sz, height: sz, borderRadius: sz / 2, backgroundColor: tone === "on" ? colors.success : tone === "warn" ? colors.warning : tone === "bad" ? colors.danger : tone === "accent" ? colors.accent : colors.placeholder }} />;
}

/** Empty state: an icon tile, one line, one quiet line, one action. */
export function Empty({ icon, title, body, action }: { icon: IconName; title: string; body?: string; action?: ReactNode }) {
  return (
    <View style={{ alignItems: "center", paddingVertical: space(12), paddingHorizontal: space(8) }} accessible={!action} accessibilityLabel={speak(title, body)}>
      <IconTile icon={icon} size={44} color={colors.textDim} />
      <Text style={[type.heading, { marginTop: space(4), textAlign: "center" }]} accessibilityRole="header">{title}</Text>
      {body ? <Text style={[type.small, { marginTop: space(1), textAlign: "center", maxWidth: 300 }]}>{body}</Text> : null}
      {action ? <View style={{ marginTop: space(5), alignSelf: "stretch", alignItems: "center" }}>{action}</View> : null}
    </View>
  );
}

/** Loading placeholder shaped like the content: a soft block that breathes. Spinners stay inside buttons. */
export function Skeleton({ width = "100%", height: h = 16, radius: r = radius.sm, style }: { width?: number | `${number}%`; height?: number; radius?: number; style?: StyleProp<ViewStyle> }) {
  const o = useSharedValue(1);
  const on = useScreenFocused();
  useEffect(() => {
    if (REDUCED_MOTION || !on) return;
    o.value = withRepeat(withSequence(withTiming(0.45, { duration: 800 }), withTiming(1, { duration: 800 })), -1, false);
    return () => cancelAnimation(o);
  }, [o, on]);
  const a = useAnimatedStyle(() => ({ opacity: o.value }));
  return <Animated.View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={[{ width, height: h, borderRadius: r, backgroundColor: colors.hover }, a, style]} />;
}
/** A few skeleton rows in a grouped card (lists while they load). */
export function SkeletonRows({ n = 4 }: { n?: number }) {
  return (
    <View style={[styles.card, styles.cardGroup]} accessibilityRole="progressbar" accessibilityLabel="Loading">
      {Array.from({ length: n }, (_, i) => (
        <Fragment key={i}>
          {i ? <View style={styles.rowSep} /> : null}
          <View style={[styles.rowItem, { gap: space(3) }]}><Skeleton width={32} height={32} /><View style={{ flex: 1, gap: 6 }}><Skeleton width={`${60 - i * 7}%`} height={12} /><Skeleton width={`${38 + i * 5}%`} height={10} /></View></View>
        </Fragment>
      ))}
    </View>
  );
}

/** One row of a grouped list: icon tile, title 15/500 + detail 13 muted, then a value, a control or a chevron. */
export function Row({ icon, glyph, title, subtitle, value, right, onPress, testID, danger }: {
  icon?: IconName; glyph?: GlyphName; title: string; subtitle?: string | null; /** A quiet value on the right ("On", "English"). */ value?: string | null; right?: ReactNode; onPress?: () => void; testID?: string; danger?: boolean;
}) {
  const body = (
    <View style={styles.rowItem}>
      {icon || glyph ? <IconTile icon={icon} glyph={glyph} size={32} color={danger ? colors.dangerText : colors.text} /> : null}
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text maxFontSizeMultiplier={1.7} style={[styles.rowTitle, danger && { color: colors.dangerText }]}>{title}</Text>
        {subtitle ? <Text maxFontSizeMultiplier={1.7} style={styles.rowDetail}>{subtitle}</Text> : null}
      </View>
      {value ? <Text style={styles.rowValue} numberOfLines={1} maxFontSizeMultiplier={CHROME_MAX_SCALE}>{value}</Text> : null}
      {right ?? (onPress && !danger ? <Glyph name="chevron" size={14} color={colors.placeholder} stroke={2} /> : null)}
    </View>
  );
  // A tappable row reads as one button ("Title. Subtitle"). A static row stays separate so a Switch or Button on its right keeps its own focus.
  return onPress ? <Press onPress={onPress} testID={testID} accessibilityLabel={speak(title, subtitle, value)} scale={0.99}>{body}</Press> : <View testID={testID}>{body}</View>;
}

/** Segmented control: equal options on a soft track and one thumb that slides to the picked one. */
export function Segmented<T extends string>({ value, options, onChange, testID, label }: {
  value: T | null; options: Array<{ value: T; label: string; disabled?: boolean; icon?: IconName; tone?: "warn" }>; onChange: (v: T) => void; testID?: string;
  /** What the choice is about, read out for the group (e.g. "Show"). */
  label?: string;
}) {
  const [w, setW] = useState(0);
  const idx = options.findIndex((o) => o.value === value);
  const x = useSharedValue(Math.max(0, idx));
  useEffect(() => { if (idx >= 0) x.value = REDUCED_MOTION ? idx : withTiming(idx, { duration: DURATION.slow, easing: easeOut }); }, [idx, x]);
  const seg = w ? (w - 6) / options.length : 0;
  const thumb = useAnimatedStyle(() => ({ width: seg, transform: [{ translateX: x.value * seg }] }));
  const warn = idx >= 0 && options[idx]?.tone === "warn";
  return (
    <View style={styles.seg} testID={testID} accessibilityRole="radiogroup" accessibilityLabel={label} onLayout={(e) => setW(e.nativeEvent.layout.width)}>
      {idx >= 0 && seg ? <Animated.View style={[styles.segThumb, warn && { backgroundColor: colors.warnSoft }, thumb]} /> : null}
      {options.map((o) => {
        const on = o.value === value;
        const fg = on ? (o.tone === "warn" ? colors.warnText : colors.text) : colors.textDim;
        return (
          <Pressable key={o.value} testID={`${testID}-${o.value}`} accessibilityRole={SEGMENT_ROLE} accessibilityLabel={o.label} accessibilityState={{ selected: on, ...(SEGMENT_ROLE === "radio" ? { checked: on } : {}), disabled: !!o.disabled }} hitSlop={{ top: hitSlopFor(40), bottom: hitSlopFor(40) }}
            disabled={o.disabled} onPress={o.disabled ? undefined : () => { if (on) return; tap(); onChange(o.value); }} style={styles.segItem}>
            <View style={[styles.row, { gap: 6 }, o.disabled && { opacity: 0.45 }]}>
              {o.icon ? <Ionicons name={o.icon} size={15} color={fg} accessible={false} /> : null}
              <Text style={{ color: fg, fontWeight: weight.medium, fontSize: size.label, fontFamily: font.text, textAlign: "center" }} numberOfLines={2} maxFontSizeMultiplier={CHROME_MAX_SCALE}>{o.label}</Text>
              {o.disabled ? <Ionicons name="lock-closed" size={11} color={colors.textDim} accessible={false} /> : null}
            </View>
          </Pressable>
        );
      })}
    </View>
  );
}

/**
 * An opaque cover over the status bar area, so scrolled content (a result card, a header) never shows under the clock
 * and battery. A hairline fades in once the content has scrolled. Place it as a sibling after the ScrollView.
 */
export function StatusBarScrim({ scrolled, color = colors.bg, line = colors.border }: { scrolled: boolean; color?: string; line?: string }) {
  const insets = useSafeAreaInsets();
  const p = useSharedValue(scrolled ? 1 : 0);
  useEffect(() => { p.value = REDUCED_MOTION ? (scrolled ? 1 : 0) : withTiming(scrolled ? 1 : 0, { duration: DURATION.base }); }, [scrolled]);
  const lineStyle = useAnimatedStyle(() => ({ opacity: p.value }));
  if (insets.top <= 0) return null;
  return (
    <View pointerEvents="none" testID="status-bar-scrim" style={{ position: "absolute", top: 0, left: 0, right: 0, height: insets.top, backgroundColor: color }}>
      <Animated.View style={[{ position: "absolute", left: 0, right: 0, bottom: 0, height: StyleSheet.hairlineWidth, backgroundColor: line }, lineStyle]} />
    </View>
  );
}

/** `onScroll` handler props and the scrolled flag (true once content has moved under the status bar). */
export function useScrolled(threshold = 2) {
  const [scrolled, setScrolled] = useState(false);
  return {
    scrolled,
    scrollProps: {
      scrollEventThrottle: 32,
      onScroll: (e: { nativeEvent: { contentOffset: { y: number } } }) => { const s = e.nativeEvent.contentOffset.y > threshold; setScrolled((v) => (v === s ? v : s)); },
    },
  };
}

/**
 * Bottom sheet: the scrim fades in, the panel springs up from the bottom edge and follows the finger on its grabber
 * (drag down or tap outside to close). 28 px top corners, the floating surface, level-3 depth. `open` drives it; it
 * stays mounted until the exit finishes.
 */
export function Sheet({ open, onClose, children, title, testID, maxHeight = "88%", padded = true, scroll = true, dirty = false, footer }: {
  open: boolean; onClose: () => void; children: ReactNode; title?: string; testID?: string; maxHeight?: `${number}%` | number; padded?: boolean; scroll?: boolean;
  /** Unsaved edit inside: a backdrop/handle tap asks before dropping it instead of closing. */
  dirty?: boolean;
  /** Pinned under the scrolling content (the sheet's one primary action). */
  footer?: ReactNode;
}) {
  const [mounted, setMounted] = useState(open);
  const p = useSharedValue(0);
  useEffect(() => {
    if (open) {
      setMounted(true);
      p.value = REDUCED_MOTION ? 1 : withSpring(1, SPRING.sheet);
    } else if (mounted) {
      if (REDUCED_MOTION) { p.value = 0; setMounted(false); return; }
      p.value = withTiming(0, { duration: DURATION.base, easing: easeIn }, (fin) => { if (fin) runOnJS(setMounted)(false); });
    }
  }, [open]);
  if (!mounted) return null;
  return <SheetPanel p={p} onClose={onClose} title={title} testID={testID} maxHeight={maxHeight} padded={padded} scroll={scroll} dirty={dirty} footer={footer}>{children}</SheetPanel>;
}

/** The mounted half of Sheet: rides the keyboard so inputs and the primary button stay visible above it. */
function SheetPanel({ p, onClose, children, title, testID, maxHeight, padded, scroll, dirty, footer }: {
  p: SharedValue<number>; onClose: () => void; children: ReactNode; title?: string; testID?: string; maxHeight: `${number}%` | number; padded: boolean; scroll: boolean; dirty: boolean; footer?: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  const { height: windowH } = useWindowDimensions();
  const inset = useKeyboardInset();
  const drag = useSharedValue(0);
  const back = useAnimatedStyle(() => ({ opacity: p.value * (1 - Math.min(1, drag.value / 400)) }));
  const panel = useAnimatedStyle(() => {
    const l = sheetLayout(inset.value, insets.bottom, windowH, insets.top, maxHeight);
    return { opacity: Math.min(1, p.value * 4), transform: [{ translateY: (1 - p.value) * Math.min(480, windowH * 0.6) + drag.value }], paddingBottom: l.panelPad, maxHeight: l.maxH };
  });
  const root = useAnimatedStyle(() => ({ paddingBottom: inset.value }));
  // First tap with the keyboard up only lowers it (the sheet and the edit stay); the next closes.
  const ask = () => Alert.alert("Discard your changes?", undefined, [{ text: "Keep editing", style: "cancel" }, { text: "Discard", style: "destructive", onPress: onClose }]);
  const dismiss = () => dismissOrClose(Keyboard, onClose, setTimeout, dirty ? ask : undefined);
  const dismissRef = useRef(dismiss);
  dismissRef.current = dismiss;
  // The grabber follows the finger; past 96 px or a quick flick it closes, otherwise it springs back.
  const pan = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponder: (_e, g) => g.dy > 6 && Math.abs(g.dy) > Math.abs(g.dx),
    onPanResponderMove: (_e, g) => { drag.value = Math.max(0, g.dy); },
    onPanResponderRelease: (_e, g) => {
      if (g.dy > 96 || g.vy > 0.9) { dismissRef.current(); drag.value = withTiming(0, { duration: DURATION.slow }); }
      else drag.value = REDUCED_MOTION ? 0 : withSpring(0, SPRING.sheet);
    },
    onPanResponderTerminate: () => { drag.value = REDUCED_MOTION ? 0 : withSpring(0, SPRING.sheet); },
  }), [drag]);
  return (
    <Modal transparent visible animationType="none" onRequestClose={dismiss} statusBarTranslucent>
      <Animated.View style={[{ flex: 1, justifyContent: "flex-end" }, root]}>
        <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: colors.scrim }, back]}>
          <Pressable style={{ flex: 1 }} onPress={dismiss} accessibilityRole="button" accessibilityLabel="Close" testID={testID ? `${testID}-backdrop` : undefined} />
        </Animated.View>
        <Animated.View style={[styles.sheet, panel]} testID={testID}
          accessibilityViewIsModal onAccessibilityEscape={onClose} accessibilityLabel={title}>
          <View {...pan.panHandlers}>
            <Pressable onPress={dismiss} accessibilityRole="button" accessibilityLabel="Close" hitSlop={{ top: 10, bottom: 10 }} style={styles.handleHit}><View style={styles.handle} /></Pressable>
            {title ? <Text style={styles.sheetTitle} accessibilityRole="header" maxFontSizeMultiplier={TITLE_MAX_SCALE}>{title}</Text> : null}
          </View>
          {scroll ? (
            <ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" style={{ flexGrow: 0, flexShrink: 1 }} contentContainerStyle={padded ? { paddingHorizontal: space(4), paddingBottom: space(1) } : undefined} showsVerticalScrollIndicator={false} bounces={false}>{children}</ScrollView>
          ) : <View style={padded ? { paddingHorizontal: space(4) } : undefined}>{children}</View>}
          {footer ? <View style={{ paddingHorizontal: space(4), paddingTop: space(3) }}>{footer}</View> : null}
        </Animated.View>
      </Animated.View>
    </Modal>
  );
}

/** One row in a sheet or a menu: icon, label + hint, a check when selected. 44 px, 12 px corners; `tone="danger"` for destructive rows. */
export function SheetOption({ icon, glyph, label, description, selected, onPress, testID, tone, right, disabled }: {
  icon?: IconName; glyph?: GlyphName; label: string; description?: string; selected?: boolean; onPress: () => void; testID?: string; tone?: "warn" | "danger"; right?: ReactNode; disabled?: boolean;
}) {
  const fg = tone === "danger" ? colors.dangerText : colors.text;
  const ic = tone === "danger" ? colors.dangerText : tone === "warn" ? colors.warnText : colors.textDim;
  return (
    <Pressable onPress={() => { tap(); onPress(); }} disabled={disabled} testID={testID} accessibilityRole="button" accessibilityLabel={speak(label, description)} accessibilityState={{ selected, disabled: !!disabled }}
      style={({ pressed }) => [styles.option, pressed && { backgroundColor: colors.hover }, disabled && { opacity: 0.45 }]}>
      {icon || glyph ? <View style={styles.optionIcon} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">{glyph ? <Glyph name={glyph} size={20} color={ic} /> : <Ionicons name={icon!} size={20} color={ic} />}</View> : null}
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={[styles.optionLabel, { color: fg }]}>{label}</Text>
        {description ? <Text style={styles.optionHint}>{description}</Text> : null}
      </View>
      {right ?? (selected ? <CheckMark size={18} color={colors.text} /> : selected === false ? <View style={{ width: 18 }} /> : null)}
    </Pressable>
  );
}
/** A menu row (same as SheetOption). */
export const MenuItem = SheetOption;
/** A small label above a run of menu rows. */
export function MenuLabel({ children }: { children: string }) { return <Text style={styles.menuLabel} accessibilityRole="header">{children}</Text>; }
/** A quiet note under a run of menu rows. */
export function MenuNote({ children, testID }: { children: ReactNode; testID?: string }) { return <Text style={styles.menuNote} testID={testID}>{children}</Text>; }
export function MenuSeparator() { return <View style={styles.menuSep} />; }

export interface MenuAction { id: string; label: string; hint?: string; icon?: IconName; glyph?: GlyphName; danger?: boolean; selected?: boolean; disabled?: boolean; onPress: () => void }
/** A menu: on a phone every floating list is a bottom sheet with a grabber. Picking a row closes it first, then acts. */
export function Menu({ open, onClose, title, actions, testID, note }: { open: boolean; onClose: () => void; title?: string; actions: MenuAction[]; testID?: string; note?: string }) {
  return (
    <Sheet open={open} onClose={onClose} title={title} testID={testID}>
      {actions.map((a) => (
        <SheetOption key={a.id} icon={a.icon} glyph={a.glyph} label={a.label} description={a.hint} selected={a.selected} disabled={a.disabled} tone={a.danger ? "danger" : undefined}
          onPress={() => { onClose(); setTimeout(a.onPress, Platform.OS === "ios" ? DURATION.slow + 60 : 0); }} testID={testID ? `${testID}-${a.id}` : undefined} />
      ))}
      {note ? <MenuNote>{note}</MenuNote> : null}
    </Sheet>
  );
}

/** Select: a field that opens its options as a menu sheet (never a bare native picker). */
export function Select<T extends string>({ label, value, options, onChange, placeholder = "Choose", testID, help }: {
  label?: string; value: T | null; options: Array<{ value: T; label: string; hint?: string }>; onChange: (v: T) => void; placeholder?: string; testID?: string; help?: string | null;
}) {
  const [open, setOpen] = useState(false);
  const cur = options.find((o) => o.value === value);
  return (
    <View style={{ marginBottom: space(3) }}>
      {label ? <Text style={styles.label} accessible={false}>{label}</Text> : null}
      <Press onPress={() => setOpen(true)} testID={testID} accessibilityLabel={speak(label, cur?.label ?? placeholder)} expanded={open} scale={0.99}
        style={[styles.input, styles.row, { justifyContent: "space-between", gap: space(2) }]}>
        <Text style={[type.reading, { flex: 1, lineHeight: 22 }, !cur && { color: colors.placeholder }]} numberOfLines={1}>{cur?.label ?? placeholder}</Text>
        <Ionicons name="chevron-down" size={16} color={colors.textDim} accessible={false} />
      </Press>
      {help ? <Text style={styles.help}>{help}</Text> : null}
      <Menu open={open} onClose={() => setOpen(false)} title={label} testID={testID ? `${testID}-menu` : undefined}
        actions={options.map((o) => ({ id: o.value, label: o.label, hint: o.hint, selected: o.value === value, onPress: () => onChange(o.value) }))} />
    </View>
  );
}

/**
 * Switch: accent when on, the knob springs across. VoiceOver / TalkBack read it as a named switch
 * ("Keep awake, switch button, on"). Use this instead of a bare Switch.
 */
export function Toggle({ value, onValueChange, label, hint, testID, disabled }: { value: boolean; onValueChange: (v: boolean) => void; label: string; hint?: string; testID?: string; disabled?: boolean }) {
  const p = useSharedValue(value ? 1 : 0);
  useEffect(() => { p.value = REDUCED_MOTION ? (value ? 1 : 0) : withSpring(value ? 1 : 0, SPRING.pop); }, [value, p]);
  const off = colors.pressed, on = colors.accent;
  const track = useAnimatedStyle(() => ({ backgroundColor: interpolateColor(Math.max(0, Math.min(1, p.value)), [0, 1], [off, on]) }));
  const knob = useAnimatedStyle(() => ({ transform: [{ translateX: p.value * 20 }] }));
  return (
    <Pressable testID={testID} disabled={disabled} onPress={() => { haptics.tap(); onValueChange(!value); }} hitSlop={{ top: 8, bottom: 8, left: 4, right: 4 }}
      accessibilityRole="switch" accessibilityLabel={label} accessibilityHint={hint} accessibilityState={{ checked: value, disabled: !!disabled }} style={disabled ? { opacity: 0.45 } : undefined}>
      <Animated.View style={[styles.toggle, track]}><Animated.View style={[styles.toggleKnob, knob]} /></Animated.View>
    </Pressable>
  );
}

const AnimatedPath = Animated.createAnimatedComponent(Path);
/** A check that draws itself (done marks, the picked row of a menu). */
export function CheckMark({ size: sz = 16, color = colors.success, stroke = 2.2, delay = 0 }: { size?: number; color?: string; stroke?: number; delay?: number }) {
  const p = useSharedValue(REDUCED_MOTION ? 1 : 0);
  useEffect(() => { if (!REDUCED_MOTION) p.value = withDelay(delay, withTiming(1, { duration: DURATION.slow, easing: easeOut })); }, [p, delay]);
  const props = useAnimatedProps(() => ({ strokeDashoffset: 22 * (1 - p.value) }));
  return (
    <Svg width={sz} height={sz} viewBox="0 0 24 24" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <AnimatedPath d="M5 12.5l4.2 4.2L19 7" fill="none" stroke={color} strokeWidth={stroke} strokeLinecap="round" strokeLinejoin="round" strokeDasharray={22} animatedProps={props} />
    </Svg>
  );
}

/** A list item that arrives after its neighbours (40 ms apart, capped): fade + an 8 px rise. Pass the item's index. */
export function Stagger({ i = 0, children, style }: { i?: number; children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const p = useSharedValue(REDUCED_MOTION ? 1 : 0);
  useEffect(() => { if (!REDUCED_MOTION) p.value = withDelay(staggerDelay(i), withTiming(1, { duration: DURATION.slow, easing: easeOut })); }, [p, i]);
  const a = useAnimatedStyle(() => ({ opacity: p.value, transform: [{ translateY: (1 - p.value) * 8 }] }));
  return <Animated.View style={[style, a]}>{children}</Animated.View>;
}

/** Announce something to a screen reader without moving focus (saves, errors, "Listening"). */
export const announce = (msg: string) => { try { AccessibilityInfo.announceForAccessibility(msg); } catch { /* ignore */ } };

/**
 * A value with - / + buttons. Exposed as one adjustable element: VoiceOver users swipe up / down to change it,
 * everyone else taps the 44 pt buttons.
 */
export function Stepper({ label, valueText, onStep, testID }: { label: string; valueText: string; onStep: (dir: 1 | -1) => void; testID?: string }) {
  return (
    <View style={[styles.row, { gap: space(2) }]} testID={testID} accessible accessibilityRole="adjustable" accessibilityLabel={label} accessibilityValue={{ text: valueText }}
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
      onAccessibilityAction={(e) => { if (e.nativeEvent.actionName === "increment") onStep(1); else if (e.nativeEvent.actionName === "decrement") onStep(-1); }}>
      <Press onPress={() => onStep(-1)} accessibilityLabel={`Earlier ${label}`} style={styles.stepBtn} scale={motionScale.pressScaleRound}><Ionicons name="remove" size={18} color={colors.text} /></Press>
      <Text style={[type.body, { minWidth: 76, textAlign: "center", fontVariant: ["tabular-nums"] }]} maxFontSizeMultiplier={CHROME_MAX_SCALE}>{valueText}</Text>
      <Press onPress={() => onStep(1)} accessibilityLabel={`Later ${label}`} style={styles.stepBtn} scale={motionScale.pressScaleRound}><Ionicons name="add" size={18} color={colors.text} /></Press>
    </View>
  );
}

const text = (o: TextStyle): TextStyle => ({ fontFamily: font.text, ...o });
export const styles = themed(() => StyleSheet.create({
  stepBtn: { width: MIN_HIT, height: MIN_HIT, borderRadius: radius.full, backgroundColor: colors.hover, alignItems: "center", justifyContent: "center" },
  row: { flexDirection: "row", alignItems: "center" },
  // Button
  btn: { minHeight: height.lg, borderRadius: radius.full, alignItems: "center", justifyContent: "center", paddingHorizontal: 22 },
  btnMd: { minHeight: height.md, borderRadius: radius.full, paddingHorizontal: space(4) },
  btnSm: { minHeight: height.chip, borderRadius: radius.full, paddingHorizontal: 12 },
  btnSmall: { minHeight: height.md, borderRadius: radius.full, paddingHorizontal: space(4) },
  btnText: text({ fontSize: size.read, fontWeight: weight.medium, letterSpacing: -0.1, textAlign: "center" }),
  // Chips
  chip: { flexDirection: "row", alignItems: "center", gap: 6, height: height.chip, paddingHorizontal: 12, borderRadius: radius.full, flexShrink: 1 },
  chipText: text({ fontSize: size.label, fontWeight: weight.medium, letterSpacing: -0.05, flexShrink: 1 }),
  filterChip: { flexDirection: "row", alignItems: "center", gap: 6, height: height.chip, paddingHorizontal: 14, borderRadius: radius.full, backgroundColor: colors.hover },
  // Surfaces
  card: { backgroundColor: colors.surface, borderRadius: radius.lg, padding: space(4), ...(depth.e1 as object) },
  cardGroup: { paddingVertical: 0 },
  rowSep: { height: StyleSheet.hairlineWidth, backgroundColor: colors.border, marginLeft: 44 },
  rowItem: { flexDirection: "row", alignItems: "center", paddingVertical: 10, gap: space(3), minHeight: height.row },
  rowTitle: text({ fontSize: size.read, lineHeight: 20, fontWeight: weight.medium, letterSpacing: -0.1, color: colors.text }),
  rowDetail: text({ fontSize: size.label, lineHeight: 18, color: colors.textDim, marginTop: 1 }),
  rowValue: text({ fontSize: size.ui, color: colors.textDim, maxWidth: 160, flexShrink: 0 }),
  section: text({ fontSize: size.label, fontWeight: weight.medium, letterSpacing: -0.05, color: colors.textDim }),
  tile: { flexDirection: "row", alignItems: "center", gap: space(3), minHeight: 60, paddingHorizontal: space(3), paddingVertical: 10, borderRadius: radius.lg, backgroundColor: colors.surface, ...(depth.e1 as object) },
  tileIcon: { width: 32, height: 32, borderRadius: radius.sm, alignItems: "center", justifyContent: "center", backgroundColor: colors.hover },
  tileTitle: text({ fontSize: size.read, lineHeight: 20, fontWeight: weight.medium, color: colors.text, letterSpacing: -0.1 }),
  tileSub: text({ fontSize: size.label, lineHeight: 18, color: colors.textDim, marginTop: 1 }),
  tileDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.accent },
  // Fields
  label: text({ fontSize: size.label, lineHeight: 18, fontWeight: weight.medium, color: colors.text, marginBottom: 6 }),
  help: text({ fontSize: size.label, lineHeight: 18, color: colors.textDim, marginTop: 6 }),
  inputRing: { borderRadius: radius.field + 3, borderWidth: 3, borderColor: "transparent", margin: -3 },
  input: {
    backgroundColor: colors.hover, borderRadius: radius.field, paddingHorizontal: 14, minHeight: height.lg, color: colors.text, fontSize: size.input, fontFamily: font.text,
    borderWidth: 1, borderColor: "transparent", ...(Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : null),
  },
  search: { flexDirection: "row", alignItems: "center", gap: space(2), minHeight: height.md, paddingHorizontal: 14, borderRadius: radius.full, backgroundColor: colors.hover },
  searchInput: { flex: 1, minWidth: 0, color: colors.text, fontSize: size.input, fontFamily: font.text, paddingVertical: 6 },
  // Small parts
  pill: { flexDirection: "row", alignItems: "center", paddingHorizontal: 8, minHeight: 22, borderRadius: radius.full, alignSelf: "flex-start" },
  dot: { width: 6, height: 6, borderRadius: 3, marginRight: 5 },
  badge: { minWidth: 18, minHeight: 18, borderRadius: 9, backgroundColor: colors.dangerStrong, alignItems: "center", justifyContent: "center", paddingHorizontal: 5 },
  badgeText: { color: "#fff", fontSize: size.caption, fontWeight: weight.bold, fontFamily: font.text },
  emptyIcon: { width: 44, height: 44, borderRadius: radius.field, backgroundColor: colors.hover, alignItems: "center", justifyContent: "center" },
  // Segmented
  seg: { flexDirection: "row", backgroundColor: colors.hover, borderRadius: radius.full, padding: 3 },
  segItem: { flex: 1, minHeight: 40, alignItems: "center", justifyContent: "center", borderRadius: radius.full, paddingHorizontal: 4 },
  segThumb: { position: "absolute", left: 3, top: 3, bottom: 3, borderRadius: radius.full, backgroundColor: isDark ? "#3A3A44" : colors.float, ...(Platform.select({ web: { boxShadow: isDark ? "none" : "0 0 0 0.5px rgba(11,11,16,0.08), 0 1px 3px rgba(11,11,16,0.12)" } as object, default: { shadowColor: "#0B0B10", shadowOpacity: isDark ? 0 : 0.12, shadowRadius: 3, shadowOffset: { width: 0, height: 1 }, elevation: isDark ? 0 : 1 } }) as object) },
  segOn: {},
  // Sheet and menu
  sheet: { backgroundColor: colors.float, borderTopLeftRadius: radius.sheet, borderTopRightRadius: radius.sheet, paddingTop: 0, width: "100%", maxWidth: 640, alignSelf: "center", ...(depth.e3 as object), borderBottomWidth: 0 },
  handleHit: { alignSelf: "center", paddingTop: 8, paddingBottom: 12, paddingHorizontal: 40 },
  handle: { width: 36, height: 5, borderRadius: 3, backgroundColor: colors.pressed },
  sheetTitle: { ...type.title3, paddingHorizontal: space(5), paddingBottom: space(3) },
  option: { flexDirection: "row", alignItems: "center", gap: space(3), paddingVertical: 10, paddingHorizontal: 12, borderRadius: radius.md, minHeight: height.lg },
  optionIcon: { width: 24, height: 24, alignItems: "center", justifyContent: "center" },
  optionLabel: text({ fontSize: size.input, lineHeight: 22, color: colors.text }),
  optionHint: text({ fontSize: size.label, lineHeight: 18, color: colors.textDim, marginTop: 1 }),
  menuLabel: text({ fontSize: size.caption, lineHeight: 16, fontWeight: weight.medium, color: colors.textFaint, paddingHorizontal: 12, paddingTop: 8, paddingBottom: 4 }),
  menuNote: text({ fontSize: size.caption, lineHeight: 16, color: colors.textFaint, paddingHorizontal: 12, paddingVertical: 8 }),
  menuSep: { height: StyleSheet.hairlineWidth, backgroundColor: colors.border, marginVertical: 6, marginHorizontal: 12 },
  // Toggle
  toggle: { width: 48, height: 28, borderRadius: 14, padding: 3, justifyContent: "center" },
  toggleKnob: { width: 22, height: 22, borderRadius: 11, backgroundColor: "#FFFFFF", ...(Platform.select({ web: { boxShadow: "0 1px 3px rgba(11,11,16,0.25)" } as object, default: { shadowColor: "#0B0B10", shadowOpacity: 0.25, shadowRadius: 2, shadowOffset: { width: 0, height: 1 }, elevation: 2 } }) as object) },
}));
