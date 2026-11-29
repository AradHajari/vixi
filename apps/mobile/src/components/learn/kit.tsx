// Learn UI kit: thin wrappers over the app's primitives (@/components/ui) and the theme scales, kept under their older
// names so the learn screens compile. The per-tool soft colours (notes, flashcards, quizzes, tutor, grading, capture,
// plan) only tint the small icon tile; every surface, button, badge and bar is the system's.
import { isSelfHosted } from "@/lib/server";
import { Ionicons } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import type { ReactNode } from "react";
import { ActivityIndicator, I18nManager, Platform, StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Circle } from "react-native-svg";
import { borderW, colors, font, height as heights, isDark, radius, size as sizes, space, type, themed, weight } from "@/theme";
import { canSellPlansInApp } from "@/lib/policy";
import { Glyph } from "../Glyph";
import { UpgradeNote } from "../UpgradeNote";
import { Button, CHROME_MAX_SCALE, Empty, IconButton as UIIconButton, Pill, Press, SectionTitle, SkeletonRows, type IconName } from "../ui";

export type Tool = "notes" | "cards" | "quiz" | "test" | "tutor" | "grading" | "capture" | "plan";

const PASTEL: Record<Tool, { light: [string, string]; dark: [string, string]; icon: IconName; label: string }> = {
  notes: { light: ["#F1E8FF", "#7A4FD0"], dark: ["#C7A6FF", "#C7A6FF"], icon: "document-text-outline", label: "Notes" },
  cards: { light: ["#FFF5BF", "#8F7200"], dark: ["#F2D35B", "#F2D35B"], icon: "albums-outline", label: "Flashcards" },
  quiz: { light: ["#E5F8D0", "#477F10"], dark: ["#A6E36B", "#A6E36B"], icon: "checkmark-done-outline", label: "Quizzes" },
  test: { light: ["#E5F8D0", "#477F10"], dark: ["#A6E36B", "#A6E36B"], icon: "timer-outline", label: "Tests" },
  tutor: { light: ["#DAF5F6", "#0B8792"], dark: ["#6FD8DF", "#6FD8DF"], icon: "chatbubble-ellipses-outline", label: "Ask Vixi" },
  grading: { light: ["#FFE4DC", "#BE4B2A"], dark: ["#FF9C82", "#FF9C82"], icon: "create-outline", label: "Grading" },
  capture: { light: ["#E0EDFF", "#2C68CF"], dark: ["#8DB8FF", "#8DB8FF"], icon: "camera-outline", label: "Capture" },
  plan: { light: ["#F1E8FF", "#7A4FD0"], dark: ["#C7A6FF", "#C7A6FF"], icon: "calendar-outline", label: "Plan" },
};

/** Tile fill and ink for a tool's icon tile (dark: a low-alpha wash of the ink). */
export function toolColors(t: Tool): { tile: string; ink: string } {
  const p = PASTEL[t];
  return isDark ? { tile: p.dark[0] + "26", ink: p.dark[1] } : { tile: p.light[0], ink: p.light[1] };
}
export const toolIcon = (t: Tool) => PASTEL[t].icon;
export const toolLabel = (t: Tool) => PASTEL[t].label;

/** The icon tile of the card family (24 / 32 / 44) in the tool's soft colour: the only place the tool colours show. */
export function ToolTile({ tool, size = 32, icon }: { tool: Tool; size?: number; icon?: IconName }) {
  const c = toolColors(tool);
  const sz = size <= 24 ? 24 : size >= 44 ? 44 : 32;
  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      style={{ width: sz, height: sz, borderRadius: sz <= 24 ? radius.xs : sz >= 44 ? radius.field : radius.sm, backgroundColor: c.tile, alignItems: "center", justifyContent: "center" }}>
      <Ionicons name={icon ?? PASTEL[tool].icon} size={sz <= 24 ? 14 : sz >= 44 ? 22 : 18} color={c.ink} />
    </View>
  );
}

/** A tool as a small card: its tile, a label and a quiet line (Learn home "jump in" row). */
export function ToolCard({ tool, label, sub, onPress, testID }: { tool: Tool; label?: string; sub?: string; onPress: () => void; testID?: string }) {
  return (
    <Press onPress={onPress} testID={testID} accessibilityLabel={label ?? toolLabel(tool)} style={k.toolCard}>
      <ToolTile tool={tool} size={44} />
      <Text style={k.toolLabel} numberOfLines={1}>{label ?? toolLabel(tool)}</Text>
      {sub ? <Text style={type.small} numberOfLines={1}>{sub}</Text> : null}
    </Press>
  );
}

/**
 * The app header (44 px bar, 36 px icon button, centred 16/600 title) for learn screens: back chevron, or a close
 * button on full-screen study modes. `fallback` is where back goes on a cold deep link. `center` replaces the title
 * (a thin progress bar while studying).
 */
export function LearnHeader({ title, subtitle, right, fallback = "/", testID, onBack, close, center }: {
  title: string; subtitle?: string | null; right?: ReactNode; fallback?: string; testID?: string; onBack?: () => void; close?: boolean; center?: ReactNode;
}) {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  return (
    <View style={[k.header, { paddingTop: insets.top }]}>
      <View style={k.bar}>
        <View style={k.side}>
          <Press hitSlop={4} testID="learn-back" accessibilityLabel={close ? "Close" : "Back"} scale={0.92} style={k.iconBtn}
            onPress={onBack ?? (() => (router.canGoBack() ? router.back() : router.replace(fallback as never)))}>
            <Ionicons name={close ? "close" : "chevron-back"} size={24} color={colors.text} style={!close && I18nManager.isRTL ? { transform: [{ scaleX: -1 }] } : undefined} />
          </Press>
        </View>
        <View style={k.mid}>
          {center ?? (
            <>
              <Text style={k.title} numberOfLines={1} testID={testID} accessibilityRole="header" maxFontSizeMultiplier={CHROME_MAX_SCALE}>{title}</Text>
              {subtitle ? <Text style={k.subtitle} numberOfLines={1} maxFontSizeMultiplier={CHROME_MAX_SCALE}>{subtitle}</Text> : null}
            </>
          )}
        </View>
        <View style={[k.side, { justifyContent: "flex-end" }]}>{right}</View>
      </View>
    </View>
  );
}

/** Header icon button (the system `IconButton`; a tiny spinner while busy). */
export function IconButton({ icon, onPress, label, testID, busy, tint }: { icon: IconName; onPress: () => void; label: string; testID?: string; busy?: boolean; tint?: string }) {
  if (busy) return <View style={k.iconBtn} testID={testID} accessibilityLabel={label} accessibilityState={{ busy: true }}><ActivityIndicator size="small" color={colors.textDim} /></View>;
  return <UIIconButton icon={icon} onPress={onPress} label={label} testID={testID} color={tint ?? colors.text} />;
}

/** A small button for header and section actions ("Scan", "Ask Vixi"): secondary, or the ink primary with `tone="ink"`. */
export function PillButton({ icon, label, onPress, testID, tone = "plain" }: { icon?: IconName; label: string; onPress: () => void; testID?: string; tone?: "plain" | "ink" | Tool }) {
  return <Button title={label} icon={icon} onPress={onPress} testID={testID} size="sm" kind={tone === "ink" ? "primary" : "secondary"} />;
}

/** Progress: a thin accent bar on a neutral track. Only green (correct) and red (wrong) may replace the accent. */
export function ProgressBar({ value, color, height = 4, style }: { value: number; color?: string; height?: number; style?: StyleProp<ViewStyle> }) {
  const pct = Math.max(0, Math.min(1, value));
  const fill = color === colors.success || color === colors.danger || color === colors.warning ? color : colors.accent;
  return (
    <View style={[{ height, borderRadius: radius.full, backgroundColor: colors.hover, overflow: "hidden" }, style]} accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: 100, now: Math.round(pct * 100) }}>
      <View style={{ width: `${pct * 100}%`, height, borderRadius: radius.full, backgroundColor: fill }} />
    </View>
  );
}

/** Result ring: percentage in the middle. */
export function Ring({ pct, size = 148, stroke = 8, color = colors.success, children }: { pct: number; size?: number; stroke?: number; color?: string; children?: ReactNode }) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const p = Math.max(0, Math.min(1, pct));
  return (
    <View style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }}>
      <Svg width={size} height={size} style={StyleSheet.absoluteFill}>
        <Circle cx={size / 2} cy={size / 2} r={r} stroke={colors.hover} strokeWidth={stroke} fill="none" />
        <Circle cx={size / 2} cy={size / 2} r={r} stroke={color} strokeWidth={stroke} fill="none" strokeLinecap="round"
          strokeDasharray={`${c * p} ${c}`} transform={`rotate(-90 ${size / 2} ${size / 2})`} />
      </Svg>
      {children}
    </View>
  );
}

export type Tone = "ok" | "warn" | "bad" | "info" | "plain";
/** The status badge (`Pill`). */
export function Badge({ label, tone = "plain", testID }: { label: string; tone?: Tone; testID?: string }) {
  return <Pill label={label} testID={testID} tone={tone === "ok" || tone === "warn" || tone === "bad" ? tone : tone === "info" ? "accent" : "dim"} />;
}

export function Section({ title, right, children, style }: { title: string; right?: ReactNode; children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={style}><SectionTitle right={right}>{title}</SectionTitle>{children}</View>;
}

/** A row in a grouped card: leading tile, title 15/500 + a quiet line, then a trailing slot or a chevron. */
export function ListRow({ lead, title, subtitle, right, onPress, testID, last }: {
  lead?: ReactNode; title: string; subtitle?: string | null; right?: ReactNode; onPress?: () => void; testID?: string; last?: boolean;
}) {
  const body = (
    <View>
      <View style={k.row}>
        {lead}
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={k.rowTitle} numberOfLines={1}>{title}</Text>
          {subtitle ? <Text style={[type.small, { marginTop: 1 }]} numberOfLines={2}>{subtitle}</Text> : null}
        </View>
        {right ?? (onPress ? <Glyph name="chevron" size={14} color={colors.placeholder} stroke={2} /> : null)}
      </View>
      {last ? null : <View style={[k.rowDivider, lead ? { marginLeft: 44 } : null]} />}
    </View>
  );
  return onPress ? <Press onPress={onPress} testID={testID} accessibilityLabel={title} scale={0.99}>{body}</Press> : <View testID={testID}>{body}</View>;
}

/** The grouped card (surface, 16 px corners, hairline). */
export function Group({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[k.group, style]}>{children}</View>;
}

/**
 * Free plan hit a paid feature (403 upgrade_required): one calm card with "See plans". `compact`: one line and the
 * button, no tile, inside another card (a grading batch saved for grading by hand).
 */
export function UpgradeCard({ message, onClose, compact }: { message?: string; onClose?: () => void; compact?: boolean }) {
  const router = useRouter();
  const sell = canSellPlansInApp(Platform.OS) && !isSelfHosted();
  if (compact) {
    return (
      <View style={k.upgradeCompact} testID="upgrade-card">
        <Text style={[type.small, { flex: 1 }]}>{sell ? message ?? "Vixi can grade these against your rubric on Plus. You still review every grade." : "AI grading is not included in your plan."}</Text>
        {sell ? <Button title="See plans" kind="secondary" size="sm" onPress={() => router.push("/billing")} testID="upgrade-see-plans" /> : null}
      </View>
    );
  }
  return (
    <UpgradeNote testID="upgrade-card" icon="sparkles-outline" start={null} cta="See plans" onClose={onClose} onOpen={onClose}
      title={sell ? "AI grading is part of Plus and Pro" : "AI grading is not included in your plan"}
      message={sell ? message ?? "Upgrade to have Vixi grade worksheets against your rubric. You review every grade." : "This isn't available on your plan."} />
  );
}

/** Loading: skeleton rows shaped like the list that is coming. */
export function Loading({ label }: { label?: string }) {
  return (
    <View style={k.loading} testID="learn-loading">
      <SkeletonRows n={4} />
      {label ? <Text style={[type.small, { marginTop: space(3), textAlign: "center" }]}>{label}</Text> : null}
    </View>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <View style={k.center} testID="learn-error">
      <Empty icon="cloud-offline-outline" title={message} action={onRetry ? <Button title="Try again" onPress={onRetry} style={{ minWidth: 160 }} /> : undefined} />
    </View>
  );
}

export function EmptyNote({ icon, title, body, action }: { icon: IconName; title: string; body?: string; action?: ReactNode }) {
  return <Empty icon={icon} title={title} body={body} action={action} />;
}

/** "Due Fri, Oct 24" / "Due tomorrow" / "Overdue · Oct 15". */
export function dueLabel(iso: string | null, now = Date.now()): string {
  if (!iso) return "No due date";
  const t = Date.parse(iso);
  const day = (x: number) => Math.floor((x - new Date(x).getTimezoneOffset() * 60_000) / 86_400_000);
  const d = day(t) - day(now);
  const date = new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  if (t < now) return `Overdue · ${date}`;
  if (d === 0) return "Due today";
  if (d === 1) return "Due tomorrow";
  if (d < 7) return `Due ${new Date(t).toLocaleDateString(undefined, { weekday: "short" })}, ${date}`;
  return `Due ${date}`;
}

export const shortDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });

export const k = themed(() => StyleSheet.create({
  header: { backgroundColor: colors.bg, zIndex: 2 },
  bar: { flexDirection: "row", alignItems: "center", minHeight: heights.lg, paddingHorizontal: space(2), gap: space(1) },
  side: { minWidth: 76, flexDirection: "row", alignItems: "center", gap: space(1) },
  mid: { flex: 1, minWidth: 0, alignItems: "center", justifyContent: "center" },
  title: { fontSize: sizes.input, fontWeight: weight.semibold, letterSpacing: -0.2, color: colors.text, fontFamily: font.text, textAlign: "center" },
  subtitle: { fontSize: sizes.caption, lineHeight: 16, color: colors.textDim, fontFamily: font.text, textAlign: "center" },
  iconBtn: { width: 36, height: 36, borderRadius: radius.md, alignItems: "center", justifyContent: "center" },
  toolCard: { width: 112, padding: space(3), borderRadius: radius.lg, backgroundColor: colors.surface, borderWidth: borderW, borderColor: colors.border, gap: 4 },
  toolLabel: { color: colors.text, fontSize: sizes.ui, lineHeight: 20, fontWeight: weight.medium, fontFamily: font.text, marginTop: space(2) },
  group: { backgroundColor: colors.surface, borderRadius: radius.lg, borderWidth: borderW, borderColor: colors.border, paddingHorizontal: space(4) },
  row: { flexDirection: "row", alignItems: "center", gap: space(3), paddingVertical: 10, minHeight: heights.row },
  rowTitle: { fontSize: sizes.read, lineHeight: 20, fontWeight: weight.medium, letterSpacing: -0.1, color: colors.text, fontFamily: font.text },
  rowDivider: { height: StyleSheet.hairlineWidth, backgroundColor: colors.border },
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: space(4) },
  loading: { flex: 1, padding: space(4) },
  screen: { flex: 1, backgroundColor: colors.bg },
  upgradeCompact: { flexDirection: "row", alignItems: "center", gap: space(3), marginTop: space(3), paddingVertical: space(2), paddingLeft: space(3), paddingRight: space(2), borderRadius: radius.md, backgroundColor: colors.hover },
  body: { paddingHorizontal: space(4), paddingBottom: space(12) },
}));
