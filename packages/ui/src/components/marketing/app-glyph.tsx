import type { ReactNode } from "react";
import { cx } from "../../lib/cx";
import type { Translator } from "../../lib/i18n/format";

/**
 * Integration glyphs: original, simple monochrome symbols on a quiet mist tile (ink glyph, hairline edge).
 * They suggest the service (a hash for Slack, a plane for Telegram) without copying anyone's trademarked logo,
 * so the app's name should always be visible nearby. One treatment site-wide: no brand-coloured fills.
 */
export type AppId =
  | "google" | "gmail" | "calendar" | "drive" | "slack" | "github" | "spotify" | "telegram" | "whatsapp" | "signal"
  | "microsoft" | "claude" | "codex" | "duffel" | "browser" | "terminal" | "files" | "phone" | "notion" | "linear"
  | "outlook" | "uber" | "opentable" | "airbnb" | "stripe" | "shopify";

export type AppCategory = "google" | "chat" | "work" | "coding" | "travel" | "money" | "computer" | "media" | "life";

export interface AppMeta {
  id: AppId;
  name: string;
  /** brand hue (kept for reference; tiles render monochrome) */
  tint: string;
  status: "live" | "soon";
  category: AppCategory;
  /** short honest qualifier, e.g. "Setup pending" */
  note?: string;
}

/** Status follows BRAND.md "Copy facts": live in beta vs coming soon. */
export const APPS: Record<AppId, AppMeta> = {
  google: { id: "google", name: "Google", tint: "#4285F4", status: "live", category: "google" },
  gmail: { id: "gmail", name: "Gmail", tint: "#EA4335", status: "live", category: "google" },
  calendar: { id: "calendar", name: "Google Calendar", tint: "#1A73E8", status: "live", category: "google" },
  drive: { id: "drive", name: "Google Drive", tint: "#0F9D58", status: "live", category: "google" },
  slack: { id: "slack", name: "Slack", tint: "#4A154B", status: "live", category: "work" },
  github: { id: "github", name: "GitHub", tint: "#24292F", status: "live", category: "coding" },
  spotify: { id: "spotify", name: "Spotify", tint: "#1DB954", status: "live", category: "media" },
  telegram: { id: "telegram", name: "Telegram", tint: "#2AABEE", status: "live", category: "chat" },
  whatsapp: { id: "whatsapp", name: "WhatsApp", tint: "#25D366", status: "live", category: "chat", note: "Linked device" },
  signal: { id: "signal", name: "Signal", tint: "#3A76F0", status: "live", category: "chat" },
  microsoft: { id: "microsoft", name: "Microsoft 365", tint: "#5E5E66", status: "live", category: "work", note: "Setup pending" },
  claude: { id: "claude", name: "Claude Code", tint: "#D97757", status: "live", category: "coding", note: "Your own subscription" },
  codex: { id: "codex", name: "Codex", tint: "#0B0B10", status: "live", category: "coding", note: "Your own subscription" },
  duffel: { id: "duffel", name: "Flights", tint: "#3B3BD1", status: "live", category: "travel" },
  browser: { id: "browser", name: "Real browser", tint: "#5B4FF5", status: "live", category: "computer", note: "On your computer" },
  terminal: { id: "terminal", name: "Terminal", tint: "#1F1F26", status: "live", category: "computer", note: "On your computer" },
  files: { id: "files", name: "Files", tint: "#2F9FE8", status: "live", category: "computer", note: "On your computer" },
  phone: { id: "phone", name: "Android", tint: "#18B583", status: "live", category: "computer", note: "iPhone coming soon" },
  notion: { id: "notion", name: "Notion", tint: "#37352F", status: "live", category: "work" },
  linear: { id: "linear", name: "Linear", tint: "#5E6AD2", status: "live", category: "work" },
  outlook: { id: "outlook", name: "Outlook", tint: "#0A64C8", status: "live", category: "work" },
  uber: { id: "uber", name: "Rides", tint: "#111114", status: "soon", category: "travel" },
  opentable: { id: "opentable", name: "Restaurants", tint: "#DA3743", status: "soon", category: "life" },
  airbnb: { id: "airbnb", name: "Stays", tint: "#FF5A5F", status: "soon", category: "travel" },
  stripe: { id: "stripe", name: "Checkout", tint: "#635BFF", status: "live", category: "money" },
  shopify: { id: "shopify", name: "Shopify", tint: "#95BF47", status: "live", category: "work" },
};

export const APP_IDS = Object.keys(APPS) as AppId[];

const S = { fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round" } as const;

/** 24×24 glyphs drawn for Vixi AI. */
export const GLYPHS: Record<AppId, ReactNode> = {
  // a bold "G" ring
  google: <path {...S} strokeWidth={2.4} d="M18.5 12h-6.2M18.4 12a6.5 6.5 0 1 1-1.9-4.6" />,
  // envelope
  gmail: <><rect {...S} x="3.5" y="6" width="17" height="12.5" rx="2.2" /><path {...S} d="m4.2 7.2 7.8 6 7.8-6" /></>,
  // calendar page
  calendar: <><rect {...S} x="4" y="5.2" width="16" height="15" rx="2.6" /><path {...S} d="M4 9.6h16M8.5 3.5v3M15.5 3.5v3" /><circle cx="12" cy="14.8" r="1.6" fill="currentColor" /></>,
  // folder with a cloud tab
  drive: <><path {...S} d="M3.5 8.2a2 2 0 0 1 2-2h3.8l2 2.2h7.2a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z" /><path {...S} d="M3.5 11h17" /></>,
  // hash
  slack: <path {...S} strokeWidth={2.2} d="M9.5 4.5 8 19.5M16 4.5l-1.5 15M5 9h14.5M4.5 15H19" />,
  // branch + merge
  github: <><circle {...S} cx="7" cy="5.8" r="2" /><circle {...S} cx="7" cy="18.2" r="2" /><circle {...S} cx="17" cy="8.5" r="2" /><path {...S} d="M7 7.8v8.4M17 10.5c0 4-5 3.2-9.2 6.2" /></>,
  // music note
  spotify: <><path {...S} d="M9.5 17.5V6.2l9-2v11" /><circle {...S} cx="7.2" cy="17.5" r="2.3" /><circle {...S} cx="16.2" cy="15.2" r="2.3" /></>,
  // paper plane
  telegram: <path {...S} d="M20.5 4 3.8 10.6l5.6 2.2m11.1-8.8-4 15.5-7.1-6.7m11.1-8.8-11.1 8.8m0 0 .2 5.4 2.6-3.1" />,
  // round bubble with a tail
  whatsapp: <><path {...S} d="M4.6 19.4l1.1-3.6A7.8 7.8 0 1 1 8.6 18.6z" /><path {...S} d="M9.4 9.6c.3 2.3 2.4 4.6 5 5" /></>,
  // bubble with dots
  signal: <><path {...S} d="M12 4.2a7.8 7.8 0 0 0-6.8 11.6L4.4 19.6l3.8-.9A7.8 7.8 0 1 0 12 4.2z" /><circle cx="8.6" cy="12" r="1.1" fill="currentColor" /><circle cx="12" cy="12" r="1.1" fill="currentColor" /><circle cx="15.4" cy="12" r="1.1" fill="currentColor" /></>,
  // four tiles
  microsoft: <><rect x="4.5" y="4.5" width="6.6" height="6.6" rx="1.2" fill="currentColor" /><rect x="12.9" y="4.5" width="6.6" height="6.6" rx="1.2" fill="currentColor" opacity=".8" /><rect x="4.5" y="12.9" width="6.6" height="6.6" rx="1.2" fill="currentColor" opacity=".8" /><rect x="12.9" y="12.9" width="6.6" height="6.6" rx="1.2" fill="currentColor" opacity=".6" /></>,
  // spark (asterisk)
  claude: <path {...S} strokeWidth={2.1} d="M12 3.8v16.4M3.8 12h16.4M6.2 6.2l11.6 11.6M17.8 6.2 6.2 17.8" />,
  // code braces
  codex: <path {...S} strokeWidth={2} d="M8.6 5.2c-2.2 0-2.6 1-2.6 2.6v1.6c0 1.2-.6 2.1-2 2.6 1.4.5 2 1.4 2 2.6v1.6c0 1.6.4 2.6 2.6 2.6M15.4 5.2c2.2 0 2.6 1 2.6 2.6v1.6c0 1.2.6 2.1 2 2.6-1.4.5-2 1.4-2 2.6v1.6c0 1.6-.4 2.6-2.6 2.6" />,
  // airplane
  duffel: <path {...S} d="M10.2 20.2 12 15l-5.3 1.3-1.4-1.4 4.6-3.4L4 8.6l1.4-1.4 7.2 1.3 3.2-3.2c1-1 2.5-1.4 3.1-.8s.2 2.1-.8 3.1l-3.2 3.2 1.3 7.2-1.4 1.4-2.9-5.9" />,
  // globe
  browser: <><circle {...S} cx="12" cy="12" r="8" /><path {...S} d="M4 12h16M12 4c2.3 2.2 3.4 4.9 3.4 8s-1.1 5.8-3.4 8c-2.3-2.2-3.4-4.9-3.4-8S9.7 6.2 12 4z" /></>,
  // prompt
  terminal: <><rect {...S} x="3.5" y="5" width="17" height="14" rx="2.4" /><path {...S} d="m7.5 10 2.6 2.2-2.6 2.2M12.5 15h4" /></>,
  // documents
  files: <><path {...S} d="M8 3.8h6.2l4.3 4.3v10a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2v-12.3a2 2 0 0 1 2-2z" /><path {...S} d="M14 3.8v4.4h4.4M9 13h6M9 16.2h4" /></>,
  // smartphone
  phone: <><rect {...S} x="6.5" y="3" width="11" height="18" rx="2.6" /><path {...S} d="M10.5 18h3" /></>,
  // letter N in a page
  notion: <><rect {...S} x="4.5" y="4.5" width="15" height="15" rx="2.4" /><path {...S} strokeWidth={2} d="M9 16V8l6 8V8" /></>,
  // diagonal strokes in a circle
  linear: <><circle {...S} cx="12" cy="12" r="8" /><path {...S} d="M6.3 14.6 14.6 6.3M8.4 17.8l9.4-9.4M12.4 19.5l7.1-7.1" /></>,
  // ring + envelope
  outlook: <><rect {...S} x="9.5" y="7" width="11" height="10" rx="1.8" /><path {...S} d="m10 8 5 3.6L20 8" /><circle {...S} strokeWidth={2.2} cx="7" cy="12" r="3.4" /></>,
  // car
  uber: <><path {...S} d="M5 15.5V12l1.8-4.6A2 2 0 0 1 8.7 6h6.6a2 2 0 0 1 1.9 1.4L19 12v3.5a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1z" /><path {...S} d="M5 12h14M6.8 16.5v1.8M17.2 16.5v1.8" /><circle cx="8.3" cy="14" r="1" fill="currentColor" /><circle cx="15.7" cy="14" r="1" fill="currentColor" /></>,
  // fork + knife
  opentable: <path {...S} d="M7.5 3.8v5.4a2 2 0 0 0 2 2v9M11.5 3.8v5.4a2 2 0 0 1-2 2M9.5 3.8v4M16.5 20.2V3.8c-1.9.8-2.8 3-2.8 6v3.4h2.8" />,
  // house
  airbnb: <><path {...S} d="M4.5 11 12 4.5l7.5 6.5V19a1 1 0 0 1-1 1H5.5a1 1 0 0 1-1-1z" /><path {...S} d="M10 20v-5h4v5" /></>,
  // card
  stripe: <><rect {...S} x="3.5" y="6" width="17" height="12" rx="2.4" /><path {...S} d="M3.5 10h17M7 14.6h4" /></>,
  // shopping bag
  shopify: <><path {...S} d="M5.8 8.2h12.4l-.9 10.6a1.6 1.6 0 0 1-1.6 1.5H8.3a1.6 1.6 0 0 1-1.6-1.5z" /><path {...S} d="M9 10.5V7.6a3 3 0 0 1 6 0v2.9" /></>,
};

/** The app's display name in `t`'s locale (`t`: a root translator). Brand names stay as they are. */
export function appName(t: Translator, id: AppId): string {
  return t(`marketing.apps.${id}.name`);
}

/** The app's short qualifier ("Setup pending", "On your computer"…) in `t`'s locale, if it has one. */
export function appNote(t: Translator, id: AppId): string | undefined {
  return APPS[id].note ? t(`marketing.apps.${id}.note`) : undefined;
}

/**
 * A small rounded-square tile for an integration. `size` = tile px (default 44).
 * `title` overrides the accessible name; pass `decorative` when a visible label sits next to it.
 */
export function AppGlyph({ app, size = 44, className, title, decorative = false }: { app: AppId; size?: number; className?: string; title?: string; decorative?: boolean }) {
  const meta = APPS[app];
  const label = title ?? meta.name;
  return (
    <span
      role={decorative ? undefined : "img"}
      aria-label={decorative ? undefined : label}
      aria-hidden={decorative || undefined}
      title={decorative ? undefined : label}
      className={cx("icon-tile relative inline-flex shrink-0 items-center justify-center bg-mist text-ink", className)}
      style={{ width: size, height: size, borderRadius: size * 0.26 }}
    >
      <svg viewBox="0 0 24 24" width={size * 0.52} height={size * 0.52} aria-hidden focusable="false">{GLYPHS[app]}</svg>
    </span>
  );
}
