/** The Settings sections, in nav order (Appearance first). The URL hash names one: `/app/settings#notifications`.
 *  "Privacy and help" (Devices, Activity, Report a problem) is `privacy`; old `#devices` links still open it (QA #37).
 *  `server` shows only to the owner of a self-hosted server. */
export const SETTINGS_SECTIONS = ["appearance", "account", "approvals", "spending", "usage", "notifications", "calendar", "privacy", "agents", "connections", "server", "danger"] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

/** Emailed links that point at a row inside a section (`#data`, `#password`), kept working. */
const TARGETS = ["password", "data"] as const;
export type SettingsHash = (typeof TARGETS)[number];

/** Older anchors (a group id inside a section) and the section that now holds them. */
const LEGACY: Record<string, SettingsSection> = {
  password: "account", data: "account", plan: "account", work: "account", school: "account", "keep-awake": "account",
  review: "approvals", "auto-mode": "approvals", spend: "spending", billing: "usage", costs: "usage", "payment-routes": "spending",
  language: "appearance",
  coding: "connections", vault: "connections",
  devices: "privacy", "report-problem": "privacy",
  // The node's `no_workspaces` / sandbox-denial errors point here (this-computer.tsx's existing `id`): a chat action can
  // deep-link straight to "Folders Vixi may use" instead of telling the person to find Settings themselves (2026-11-25).
  "this-computer-folders": "privacy",
};

/** The row a URL hash names for an emailed link, or null for no hash / anything else. */
export function settingsHashTarget(hash: string): SettingsHash | null {
  const id = hash.replace(/^#/, "");
  return (TARGETS as readonly string[]).includes(id) ? (id as SettingsHash) : null;
}

/** The section a URL hash opens (a section id or a legacy anchor inside one), or null. */
export function settingsSectionOf(hash: string): SettingsSection | null {
  const id = hash.replace(/^#/, "");
  if ((SETTINGS_SECTIONS as readonly string[]).includes(id)) return id as SettingsSection;
  return LEGACY[id] ?? null;
}

/** The hash for a section ("" for none). */
export const sectionHash = (s: SettingsSection | null): string => (s ? `#${s}` : "");

/** Password rules shown live in the Set password sheet. */
export function passwordChecks(pw: string): { length: boolean; mix: boolean; ok: boolean } {
  const length = pw.length >= 8;
  const mix = /[A-Za-z\p{L}]/u.test(pw) && /[\d\p{P}\p{S}]/u.test(pw);
  return { length, mix, ok: length && mix };
}
