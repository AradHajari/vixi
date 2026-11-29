// The empty chat (docs/design/SYSTEM.md): Vixi waves once then idles, a title, one quiet line, and the account's
// starters as tidy tiles (two columns, staggering in). Used by the new-chat screen and Home.
import type { Starter } from "@hermes/protocol";
import { useEffect, useState } from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { Vixi } from "@/components/brand";
import { type GlyphName } from "@/components/Glyph";
import { IconTile, Press, Stagger, TITLE_MAX_SCALE } from "@/components/ui";
import { STARTER_GLYPH, starterSubtitle } from "@/lib/starters";
import { borderW, colors, font, radius, size, space, themed, type, weight } from "@/theme";

/** Vixi greeting: the wave pose for a moment, then the idle pose with its slow float. One mascot per view. */
export function WavingVixi({ size: sz = 96 }: { size?: number }) {
  const [idle, setIdle] = useState(false);
  useEffect(() => { const t = setTimeout(() => setIdle(true), 2600); return () => clearTimeout(t); }, []);
  return <Vixi pose={idle ? "hello2" : "wave"} size={sz} float />;
}

export interface StarterExtra { key: string; label: string; glyph: GlyphName; onPress: () => void }

/** Starters as tiles: an icon tile on top, the label under it. Two per row; a lone last tile spans the row. */
export function StarterGrid({ starters, connecting, onStarter, extra }: {
  starters: Starter[] | null; connecting: string | null; onStarter: (s: Starter) => void; extra?: StarterExtra[];
}) {
  const items = [
    ...(starters ?? []).map((s) => ({ key: s.key, label: s.label, glyph: STARTER_GLYPH[s.icon] ?? ("sparkle" as GlyphName), busy: connecting === s.key, hint: starterSubtitle(s, connecting === s.key), onPress: () => onStarter(s) })),
    ...(extra ?? []).map((x) => ({ key: x.key, label: x.label, glyph: x.glyph, busy: false, hint: "", onPress: x.onPress })),
  ];
  if (!items.length) return null;
  return (
    <View style={styles.grid}>
      {items.map((it, i) => (
        <Stagger key={it.key} i={i} style={[styles.cell, items.length % 2 === 1 && i === items.length - 1 ? { flexBasis: "100%" } : null]}>
          <Press onPress={it.onPress} disabled={!!connecting} busy={it.busy} dim={!it.busy} testID={`starter-${it.key}`} accessibilityLabel={it.hint ? `${it.label}. ${it.hint}` : it.label} style={styles.tile}>
            <View style={styles.tileTop}>
              <IconTile glyph={it.glyph} />
              {it.busy ? <ActivityIndicator color={colors.textDim} /> : null}
            </View>
            <Text style={styles.label} numberOfLines={2}>{it.label}</Text>
          </Press>
        </Stagger>
      ))}
    </View>
  );
}

/** The whole empty state: mascot, title, lead, starters. */
export function EmptyChatHero({ title = "What should Vixi do?", lead = "Ask for anything, or start with one of these.", children }: { title?: string; lead?: string; children?: React.ReactNode }) {
  return (
    <View style={styles.hero}>
      <WavingVixi />
      <Text style={[type.title2, { marginTop: space(3), textAlign: "center" }]} accessibilityRole="header" maxFontSizeMultiplier={TITLE_MAX_SCALE}>{title}</Text>
      <Text style={styles.lead}>{lead}</Text>
      {children}
    </View>
  );
}

const styles = themed(() => StyleSheet.create({
  hero: { alignItems: "center" },
  lead: { fontSize: size.read, lineHeight: 22, color: colors.textDim, fontFamily: font.text, textAlign: "center", marginTop: space(1), maxWidth: 320 },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: space(3), alignSelf: "stretch", marginTop: space(6) },
  cell: { flexBasis: "45%", flexGrow: 1, minWidth: 0 },
  tile: { minHeight: 96, padding: space(3), borderRadius: radius.lg, backgroundColor: colors.surface, borderWidth: borderW, borderColor: colors.border, justifyContent: "space-between", gap: space(3) },
  tileTop: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  label: { fontSize: size.read, lineHeight: 20, fontWeight: weight.medium, letterSpacing: -0.1, color: colors.text, fontFamily: font.text },
}));
