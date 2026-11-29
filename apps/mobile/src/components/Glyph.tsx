// The landing demos' line glyphs (apps/website/components/demos/icons.tsx `Ico`, 24 px grid, round caps) and their
// neutral tile (`GlyphTile`, the web `.tile`): the glyph on the soft neutral fill, no border. Used for the chat's tool
// steps, the folded "N steps" row, Home's tiles and list rows.
import type { ToolIcon } from "@hermes/client";
import { I18nManager, View, type StyleProp, type ViewStyle } from "react-native";
import Svg, { Path } from "react-native-svg";
import { colors } from "@/theme";

const P = {
  check: "M5 12.5l4.2 4.2L19 7",
  x: "M6 6l12 12M18 6L6 18",
  mail: "M3.5 6.5h17v11h-17zM4 7l8 6 8-6",
  calendar: "M4 6.5h16V20H4zM4 10.5h16M8.5 3.5v5M15.5 3.5v5",
  hash: "M9.5 4L8 20M16 4l-1.5 16M4.5 9h15M4 15h15",
  branch: "M7 4v11M7 15a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zM17 9a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM17 9c0 4-10 2.5-10 6",
  bubble: "M5 18.5l1.2-3.4A7.5 7.5 0 1 1 9 18.1z",
  sparkle: "M12 3.5l1.9 6.1 6.1 1.9-6.1 1.9L12 19.5l-1.9-6.1-6.1-1.9 6.1-1.9z",
  terminal: "M4 5h16v14H4zM7.5 10l3 2.5-3 2.5M12.5 15.5H16",
  globe: "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM3.5 12h17M12 3.5c2.5 2.6 3.5 5.4 3.5 8.5s-1 5.9-3.5 8.5c-2.5-2.6-3.5-5.4-3.5-8.5S9.5 6.1 12 3.5z",
  phone: "M8 3h8a1.5 1.5 0 0 1 1.5 1.5v15A1.5 1.5 0 0 1 16 21H8a1.5 1.5 0 0 1-1.5-1.5v-15A1.5 1.5 0 0 1 8 3zM10.5 18h3",
  laptop: "M5 6h14v9.5H5zM3 18.5h18",
  plane: "M10.5 13.5L3.5 11l1.4-1.4 7.1.9 4.6-4.6a1.8 1.8 0 0 1 2.5 2.5l-4.6 4.6.9 7.1-1.4 1.4-2.5-7-3 3v2.5L7.3 21l-1.1-3.2L3 16.7l1-1.2h2.5z",
  card: "M3.5 6h17v12h-17zM3.5 10h17M7 14.5h3.5",
  shield: "M12 3.5l7 2.6v5.4c0 4.4-3 7.7-7 9-4-1.3-7-4.6-7-9V6.1zM8.8 12l2.3 2.3 4.2-4.3",
  lock: "M6.5 10.5h11V20h-11zM8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5",
  mic: "M12 3.5a2.8 2.8 0 0 1 2.8 2.8v5.4a2.8 2.8 0 0 1-5.6 0V6.3A2.8 2.8 0 0 1 12 3.5zM6.5 11.5a5.5 5.5 0 0 0 11 0M12 17v3.5",
  up: "M12 19V5M6 11l6-6 6 6",
  send: "M20 4L3.8 10.6l6.6 2.9 2.9 6.6zM20 4l-9.6 9.5",
  search: "M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM15.5 15.5L20 20",
  file: "M6.5 3.5h7l4 4V20.5h-11zM13.5 3.5v4h4M9 12.5h6M9 16h6",
  bolt: "M13 3L5.5 13.5H12L11 21l7.5-10.5H12z",
  user: "M12 4a3.8 3.8 0 1 0 0 7.6A3.8 3.8 0 0 0 12 4zM5 20c.8-3.6 3.6-5.6 7-5.6s6.2 2 7 5.6",
  clock: "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM12 7.5V12l3 2",
  bell: "M6.5 16.5V11a5.5 5.5 0 0 1 11 0v5.5l1.5 1.5H5zM10 20.5h4",
  pen: "M4 20l1-4.5L15.5 5a2.1 2.1 0 0 1 3 3L8 18.5zM13.5 7l3 3",
  bookmark: "M7 3.5h10v17l-5-3.6-5 3.6z",
  brain: "M9 4.5a3 3 0 0 0-3 3 3 3 0 0 0-1.5 5.3A3 3 0 0 0 7 17.5a2.8 2.8 0 0 0 5 1.2V5.7A3 3 0 0 0 9 4.5zM15 4.5a3 3 0 0 1 3 3 3 3 0 0 1 1.5 5.3 3 3 0 0 1-2.5 4.7 2.8 2.8 0 0 1-5 1.2",
  refund: "M4.5 9.5h11a4.5 4.5 0 0 1 0 9H9M8 6L4.5 9.5 8 13",
  receipt: "M6 3.5h12v17l-2-1.4-2 1.4-2-1.4-2 1.4-2-1.4-2 1.4zM9 8.5h6M9 12h6M9 15.5h3.5",
  store: "M4 9.5L5.5 4.5h13L20 9.5M4 9.5h16v0a2.7 2.7 0 0 1-5.3 0 2.7 2.7 0 0 1-5.4 0A2.7 2.7 0 0 1 4 9.5zM5.5 12v8h13v-8M10 20v-4.5h4V20",
  folder: "M3.5 6.5h6l2 2h9v11h-17z",
  link: "M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1",
  chevron: "M9 6l6 6-6 6",
  arrow: "M5 12h14M13 6l6 6-6 6",
  plus: "M12 5v14M5 12h14",
  dots: "M6 12h.01M12 12h.01M18 12h.01",
  eye: "M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12zM12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z",
  pin: "M12 21s-6.5-5.6-6.5-10.5a6.5 6.5 0 0 1 13 0C18.5 15.4 12 21 12 21zM12 8.5a2 2 0 1 0 0 4 2 2 0 0 0 0-4z",
  // The web app's tool glyphs (components/app/chat/tool-icons.tsx) for keys the demo set has no drawing for.
  cursor: "M6 4.5l12.5 5.2-5.3 1.9-1.9 5.3zM13.2 11.6l4.8 4.8",
  keyboard: "M3 6.5h18v11H3zM7 10.2h.01M10.3 10.2h.01M13.7 10.2h.01M17 10.2h.01M8 14h8",
  scroll: "M7.5 8a4.5 4.5 0 0 1 9 0v8a4.5 4.5 0 0 1-9 0zM12 7.5v3M10 15.5l2 2 2-2",
  camera: "M4 8.5A1.5 1.5 0 0 1 5.5 7h2l1.5-2h6l1.5 2h2A1.5 1.5 0 0 1 20 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5zM12 9.5a3.3 3.3 0 1 0 0 6.6 3.3 3.3 0 0 0 0-6.6z",
  code: "M8.5 7.5L4 12l4.5 4.5M15.5 7.5L20 12l-4.5 4.5M13.3 5.5l-2.6 13",
  image: "M3.5 4.5h17v15h-17zM9 8a1.6 1.6 0 1 0 0 3.2A1.6 1.6 0 0 0 9 8zM20.5 15.5l-4.5-4.5-8.5 8.5",
  list: "M9 7h11M9 12h11M9 17h11M4.5 7h.01M4.5 12h.01M4.5 17h.01",
  key: "M8 11a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM11 12l8-8M16 7l2.5 2.5",
  home: "M4 10.5L12 4l8 6.5V19a1.5 1.5 0 0 1-1.5 1.5H15v-6h-6v6H5.5A1.5 1.5 0 0 1 4 19z",
  music: "M9 17.5V5.5l10-2v12M6.5 15a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zM16.5 13a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z",
  tabs: "M3.5 6.5h17v13h-17zM3.5 10.5h17M7.5 6.5V4.5h5v2",
  download: "M12 4v11M7.5 10.5L12 15l4.5-4.5M5 19.5h14",
  wrench: "M14.7 6.3a4 4 0 0 0-5.3 5.3L4 17l3 3 5.4-5.4a4 4 0 0 0 5.3-5.3l-2.5 2.5-2.6-.4-.4-2.6z",
} as const;

export type GlyphName = keyof typeof P;

/** One line glyph in `color` (defaults to the text colour). */
export function Glyph({ name, size = 16, color = colors.text, stroke = 1.8 }: { name: GlyphName; size?: number; color?: string; stroke?: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={name === "chevron" && I18nManager.isRTL ? { transform: [{ scaleX: -1 }] } : undefined}>
      <Path d={P[name] ?? P.dots} fill={name === "sparkle" ? color : "none"} stroke={color} strokeWidth={stroke} strokeLinecap="round" strokeLinejoin="round" />
    </Svg>
  );
}

/** `#RRGGBB` + alpha → `#RRGGBBAA` (any other colour string is returned unchanged). */
export const tint = (hex: string, a: number) => (/^#[0-9a-f]{6}$/i.test(hex) ? hex + Math.round(a * 255).toString(16).padStart(2, "0") : hex);

/** The neutral system tile (the web `.tile`): the glyph in `color` on the soft neutral fill, no border. Corners 6 under 28 px, 8 up to 40, 12 from 44. */
export function GlyphTile({ name, size = 20, color = colors.text, style }: { name: GlyphName; size?: number; color?: string; style?: StyleProp<ViewStyle> }) {
  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      style={[{ width: size, height: size, borderRadius: size < 28 ? 6 : size < 44 ? 8 : 12, alignItems: "center", justifyContent: "center", backgroundColor: colors.hover }, style]}>
      <Glyph name={name} size={Math.round(size * 0.56)} color={color} stroke={size >= 28 ? 1.8 : 2} />
    </View>
  );
}

/** The demo glyph for each shared tool icon key (packages/client describeTool). */
const TOOL: Record<ToolIcon, GlyphName> = {
  globe: "globe", cursor: "cursor", keyboard: "keyboard", scroll: "scroll", camera: "camera", terminal: "terminal", code: "code",
  file: "file", "file-edit": "pen", search: "search", brain: "bookmark", send: "send", mail: "mail", calendar: "calendar", card: "card",
  image: "image", laptop: "laptop", list: "list", sparkle: "sparkle", key: "key", clock: "clock", home: "home", music: "music",
  github: "branch", tabs: "tabs", download: "download", wrench: "wrench", chat: "bubble", eye: "eye", undo: "refund", link: "link",
};
export const toolGlyph = (k: ToolIcon | string | undefined): GlyphName => (k && (TOOL as Record<string, GlyphName>)[k]) || "bolt";
