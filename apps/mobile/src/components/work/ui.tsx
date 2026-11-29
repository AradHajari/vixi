// Work screens are built from the app's primitives (@/components/ui). This file keeps the older Work names as thin
// wrappers so callers compile; none of them defines a look of its own.
import * as WebBrowser from "expo-web-browser";
import type { ReactNode } from "react";
import { Text, View, type StyleProp, type TextInputProps, type TextStyle, type ViewStyle } from "react-native";
import { ScreenHeader, TabHeader } from "@/components/ScreenHeader";
import { Glyph } from "@/components/Glyph";
import { Button, Card as UICard, Empty, Field, FilterChip, IconTile, Pill, Press, SectionTitle, SkeletonRows, type IconName as UIIconName } from "@/components/ui";
import { haptics } from "@/lib/haptics";
import type { Tone } from "@/lib/work";
import { colors, font, radius, size, space, type, weight } from "@/theme";
import type { WorkTheme } from "./theme";

export type IconName = UIIconName;
export const haptic = { tap: haptics.tap, success: haptics.success, warn: haptics.warn };

export function toneColors(t: WorkTheme, tone: Tone) {
  switch (tone) {
    case "ok": return { fg: t.ok, bg: t.okSoft };
    case "warn": return { fg: t.warn, bg: t.warnSoft };
    case "bad": return { fg: t.bad, bg: t.badSoft };
    case "accent": return { fg: t.accent, bg: t.accentSoft };
    default: return { fg: t.dim, bg: t.sunk };
  }
}

export function Screen({ children, testID }: { children: ReactNode; testID?: string }) {
  return <View testID={testID} style={{ flex: 1, backgroundColor: colors.bg }}>{children}</View>;
}

/** The app header: `TabHeader` (drawer button) on the Work home, `ScreenHeader` (back chevron) on its sub-pages. */
export function Header({ title, back, right, scrolled, largeTitle = true }: { title: string; /** Shown by the page's `PageTitle` lead instead. */ subtitle?: string | null; back?: boolean; right?: ReactNode; scrolled?: boolean; largeTitle?: boolean }) {
  // With no history (a deep link) Back goes to the Work home, as before.
  // The small title shows once the page's large title has scrolled away.
  if (back) return <ScreenHeader title={largeTitle && !scrolled ? "" : title} right={right} scrolled={!!scrolled} fallback={"/work" as "/"} />;
  return <TabHeader title={title} right={right ?? null} scrolled={scrolled} largeTitle={largeTitle} />;
}

/** The system card; tappable when `onPress` is given. */
export function Card({ children, style, testID, onPress, label }: { children: ReactNode; style?: StyleProp<ViewStyle>; testID?: string; onPress?: () => void; label?: string }) {
  if (!onPress) return <UICard testID={testID} style={style}>{children}</UICard>;
  return <Press testID={testID} accessibilityLabel={label} onPress={onPress} scale={0.99}><UICard style={style}>{children}</UICard></Press>;
}

/** A status label (`Pill`), or a filter chip when it can be tapped (`tone="accent"` = picked). */
export function Chip({ label, tone = "dim", icon, testID, onPress }: {
  label: string; tone?: Tone; icon?: IconName; testID?: string; onPress?: () => void; accessibilityLabel?: string; size?: "sm" | "md";
}) {
  if (onPress) return <FilterChip label={label} icon={icon} selected={tone === "accent"} onPress={onPress} testID={testID} />;
  return <Pill label={label} tone={tone === "ok" || tone === "warn" || tone === "bad" || tone === "accent" ? tone : "dim"} testID={testID} />;
}

/** The card header of the family: a 32 px icon tile (or any leading node), a 16/600 title, a quiet line, and a badge or value on the right. */
export function CardHead({ icon, leading, title, subtitle, right, subtitleTestID, lines = 2 }: { icon?: IconName; leading?: ReactNode; title: string; subtitle?: string | null; right?: ReactNode; subtitleTestID?: string; lines?: number }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: space(3) }}>
      {leading ?? (icon ? <IconTile icon={icon} size={32} /> : null)}
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={type.heading} numberOfLines={lines}>{title}</Text>
        {subtitle ? <Text style={[type.small, { marginTop: 1 }]} numberOfLines={lines} testID={subtitleTestID}>{subtitle}</Text> : null}
      </View>
      {right}
    </View>
  );
}

/** One tappable card row that opens a page: icon tile, title, a quiet line, a chevron. */
export function LinkCard({ icon, title, subtitle, onPress, testID, label, role }: { icon: IconName; title: string; subtitle?: string; onPress: () => void; testID?: string; label?: string; role?: "button" | "search" }) {
  return (
    <Press onPress={onPress} testID={testID} accessibilityLabel={label ?? title} role={role} scale={0.99}>
      <UICard style={{ paddingVertical: space(3) }}>
        <CardHead icon={icon} title={title} subtitle={subtitle} lines={1} right={<Glyph name="chevron" size={14} color={colors.placeholder} stroke={2} />} />
      </UICard>
    </Press>
  );
}

/** A list that is still loading: skeleton rows shaped like it. */
export const Loading = SkeletonRows;

/** A link in the accent colour (section actions, "See all"). */
export function LinkText({ children, onPress, testID }: { children: string; onPress: () => void; testID?: string }) {
  return <Text onPress={onPress} accessibilityRole="link" testID={testID} suppressHighlighting style={{ color: colors.accentStrong, fontSize: size.ui, fontWeight: weight.medium, fontFamily: font.text, paddingVertical: 4, paddingLeft: space(2) }}>{children}</Text>;
}

export type BtnKind = "primary" | "secondary" | "ghost" | "danger" | "go";
export function Btn({ small, ...rest }: {
  title: string; onPress?: () => void; kind?: BtnKind; icon?: IconName; busy?: boolean; disabled?: boolean; testID?: string; style?: StyleProp<ViewStyle>; small?: boolean;
}) {
  return <Button {...rest} size={small ? "md" : "lg"} />;
}

export function Section({ title, right, children, style }: { title: string; right?: ReactNode; children?: ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={style}><SectionTitle right={right}>{title}</SectionTitle>{children}</View>;
}

/** The system field (no bottom margin, so it sits in rows and gaps); `trailing` goes to its right. */
export function Input(props: TextInputProps & { testID?: string; icon?: IconName; trailing?: ReactNode }) {
  const { icon: _icon, trailing, ...rest } = props;
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: space(2) }}>
      <View style={{ flex: 1, marginBottom: -space(3) }}><Field {...rest} /></View>
      {trailing}
    </View>
  );
}

/** Initials on a neutral tile: round for people, a rounded square for AI teammates. */
export function Avatar({ name, size: sz = 32, agent }: { name: string; size?: number; agent?: boolean }) {
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("") || "?";
  return (
    <View style={{ width: sz, height: sz, borderRadius: agent ? (sz >= 44 ? radius.field : radius.sm) : sz / 2, backgroundColor: colors.hover, alignItems: "center", justifyContent: "center" }}
      importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
      <Text style={{ color: colors.text, fontWeight: weight.semibold, fontSize: sz >= 44 ? size.input : size.label, fontFamily: font.text }}>{initials}</Text>
    </View>
  );
}

export const EmptyState = Empty;

export function ErrorText({ children, testID }: { children: string | null; testID?: string }) {
  if (!children) return null;
  return <Text testID={testID} accessibilityLiveRegion="polite" style={[type.small, { color: colors.dangerText, marginTop: space(2) }]}>{children}</Text>;
}

/** Text in the system's type styles. */
export function T({ children, kind = "body", style, numberOfLines, testID }: {
  children: ReactNode; kind?: "body" | "small" | "title" | "heading" | "faint"; style?: StyleProp<TextStyle>; numberOfLines?: number; testID?: string;
}) {
  const k = kind === "body" ? type.body : kind === "small" ? type.small : kind === "faint" ? type.caption : kind === "heading" ? type.heading : type.title3;
  return <Text testID={testID} numberOfLines={numberOfLines} style={[k, style]}>{children}</Text>;
}

/** Opens a cited document or search result in the in-app browser (http/https only). */
export function openDoc(url: string | null | undefined) {
  if (url && /^https?:\/\//.test(url)) void WebBrowser.openBrowserAsync(url, { presentationStyle: WebBrowser.WebBrowserPresentationStyle.PAGE_SHEET }).catch(() => undefined);
}
