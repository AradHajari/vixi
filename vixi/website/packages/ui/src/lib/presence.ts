// One status vocabulary for a device on every web surface (Devices, Computers, the chat's device menu): Online, Working,
// Offline, or "Offline · last seen <when>" only when that time is known (@hermes/client presenceOf). Keys: app.presence.
import { PRESENCE_TEXT, type PresenceCode } from "@hermes/client";
import { relativeTime } from "./format";
import { tf } from "./i18n/fallback";
import type { Translator } from "./i18n/format";

const KEY: Record<PresenceCode, string> = { online: "online", working: "working", offline: "offline", offline_seen: "offlineSince" };

/** `t` = useT("app.presence"). */
export function presenceText(t: Translator, p: { code: PresenceCode; lastSeen: string | number | null }): string {
  return tf(t, KEY[p.code], PRESENCE_TEXT[p.code], p.code === "offline_seen" ? { when: relativeTime(p.lastSeen) } : undefined);
}
