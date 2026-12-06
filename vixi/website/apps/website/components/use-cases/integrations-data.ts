/**
 * The /integrations catalog. Status and names come from APPS (components/marketing/app-glyph); how you connect
 * follows packages/protocol/connections.json (oauth, qr_link, device_code, paste_token/secret, device_only, node_pair).
 *
 * Structure lives here; the copy (what Vixi does, how you connect, search words) is in messages under
 * integrations.apps.<id>, integrations.groups.<id> and integrations.connect.<style>. Use integrationsFor(t),
 * groupsFor(t) and connectLabelsFor(t) with a root translator.
 */
import { APPS, type AppId } from "@/components/marketing";
import type { Translator } from "@vixi/ui/lib/i18n/format";

export type GroupId = "email" | "chat" | "code" | "travel" | "devices" | "soon";

export const GROUP_IDS: readonly GroupId[] = ["code", "chat", "travel", "devices", "email", "soon"];

export type ConnectStyle = "google" | "oauth" | "qr" | "device_code" | "token" | "vault" | "device" | "pair" | "none" | "soon";

/** One catalog entry's structure (no copy). */
export interface IntegrationBase {
  /** anchor id; equals the AppId where there is one */
  id: string;
  /** brand name (from APPS); undefined for entries whose name is translated (cards, logins) */
  brand?: string;
  /** glyph to show; `icon` is used when there's no matching AppId */
  app?: AppId;
  icon?: "key" | "card";
  tint?: string;
  status: "live" | "soon";
  /** APPS status note, e.g. "Setup pending" (structural: it is not shown as text) */
  note?: string;
  group: GroupId;
  connect: ConnectStyle;
}

/** An entry with its copy in the visitor's language. */
export interface Integration extends IntegrationBase {
  name: string;
  can: string[];
  /** overrides the default "how you connect" label */
  connectLabel?: string;
  /** a short extra note after the label */
  connectNote?: string;
  /** extra words matched by search */
  keywords?: string;
}

const live = (app: AppId, group: GroupId, connect: ConnectStyle): IntegrationBase => ({
  id: app, brand: APPS[app].name, app, status: APPS[app].status, note: APPS[app].note, group, connect,
});

export const INTEGRATIONS: IntegrationBase[] = [
  live("github", "code", "oauth"),
  live("linear", "code", "oauth"),
  live("notion", "code", "oauth"),
  live("shopify", "code", "oauth"),
  live("claude", "code", "token"),
  live("codex", "code", "device_code"),

  live("slack", "chat", "oauth"),
  live("whatsapp", "chat", "qr"),
  live("spotify", "chat", "oauth"),
  live("telegram", "chat", "qr"),
  live("signal", "chat", "qr"),

  { id: "cards", icon: "card", tint: "#1F1F26", status: "live", group: "travel", connect: "device" },
  live("duffel", "travel", "none"),
  live("stripe", "travel", "none"),
  { id: "logins", icon: "key", tint: "#3A3A44", status: "live", group: "travel", connect: "vault" },

  live("phone", "devices", "none"),
  live("files", "devices", "pair"),
  live("terminal", "devices", "pair"),
  live("browser", "devices", "pair"),

  live("drive", "email", "google"),
  live("google", "email", "google"),
  live("calendar", "email", "google"),
  live("gmail", "email", "google"),
  live("microsoft", "email", "oauth"),
  live("outlook", "email", "oauth"),

  ...(["airbnb", "opentable", "uber"] as const).map((app): IntegrationBase => ({
    id: app, brand: APPS[app].name, app, status: "soon", group: "soon", connect: "soon",
  })),
];

/** The catalog with its copy in `t`'s locale. */
export function integrationsFor(t: Translator): Integration[] {
  return INTEGRATIONS.map((b) => {
    const k = `integrations.apps.${b.id}`;
    const opt = (f: string) => (t.has(`${k}.${f}`) ? t(`${k}.${f}`) : undefined);
    return { ...b, name: b.brand ?? t(`${k}.name`), can: t.raw<string[]>(`${k}.can`), connectLabel: opt("connectLabel"), connectNote: opt("connectNote"), keywords: opt("keywords") };
  });
}

export function groupsFor(t: Translator): { id: GroupId; label: string }[] {
  return GROUP_IDS.map((id) => ({ id, label: t(`integrations.groups.${id}`) }));
}

export function connectLabelsFor(t: Translator): Record<ConnectStyle, string> {
  const styles: ConnectStyle[] = ["google", "oauth", "qr", "device_code", "token", "vault", "device", "pair", "none", "soon"];
  return Object.fromEntries(styles.map((s) => [s, t(`integrations.connect.${s}`)])) as Record<ConnectStyle, string>;
}
