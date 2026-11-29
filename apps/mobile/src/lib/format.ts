import { parseConnectLine, parseUiAction } from "@hermes/protocol";
import { continuedFrom, isInternalPrompt, stripRecoveryNote } from "@hermes/client";
import { lt } from "@/components/chat/live/strings";
import { tr, trf } from "@/i18n";
export function toMs(v: unknown): number {
  const ms = typeof v === "number" ? (v < 1e12 ? v * 1000 : v) : typeof v === "string" ? Date.parse(v) : NaN;
  return !ms || isNaN(ms) ? 0 : ms;
}

export function relTime(v: unknown, now = Date.now()): string {
  const ms = toMs(v);
  if (!ms) return "";
  const d = (now - ms) / 1000;
  if (d < 60) return "now";
  if (d < 3600) return `${Math.floor(d / 60)}m`;
  if (d < 86400) return `${Math.floor(d / 3600)}h`;
  if (d < 7 * 86400) return `${Math.floor(d / 86400)}d`;
  return new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** "just now" / "5 min ago" / "3 h ago" / "2 d ago" / "Oct 12", with a leading verb ("seen just now"). Never "now ago". */
export function agoPhrase(v: unknown, now = Date.now(), verb = ""): string {
  const ms = toMs(v);
  if (!ms) return "";
  const d = Math.max(0, (now - ms) / 1000);
  const lead = verb ? `${verb} ` : "";
  if (d < 60) return `${lead}just now`;
  if (d < 3600) return `${lead}${Math.floor(d / 60)} min ago`;
  if (d < 86400) return `${lead}${Math.floor(d / 3600)} h ago`;
  if (d < 7 * 86400) return `${lead}${Math.floor(d / 86400)} d ago`;
  return `${lead}${new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" })}`;
}

/** Spoken form for VoiceOver ("5 minutes ago"). */
export function agoSpoken(v: unknown, now = Date.now()): string {
  const ms = toMs(v);
  if (!ms) return "";
  const d = Math.max(0, (now - ms) / 1000);
  const n = (k: number, u: string) => `${k} ${u}${k === 1 ? "" : "s"} ago`;
  if (d < 60) return "just now";
  if (d < 3600) return n(Math.floor(d / 60), "minute");
  if (d < 86400) return n(Math.floor(d / 3600), "hour");
  if (d < 7 * 86400) return n(Math.floor(d / 86400), "day");
  return new Date(ms).toLocaleDateString(undefined, { month: "long", day: "numeric" });
}

export function money(amount: number, currency: string): string {
  try { return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(amount); } catch { return `${amount.toFixed(2)} ${currency}`; }
}

/** Groups items by recency (Today / Yesterday / Previous 7 days / Older), keeping their order inside each group. */
export function dateGroups<T>(items: T[], when: (x: T) => unknown, now = Date.now()): Array<{ title: string; data: T[] }> {
  const day = new Date(now); day.setHours(0, 0, 0, 0);
  const today = day.getTime();
  const yesterday = today - 86400_000;
  const week = today - 7 * 86400_000;
  const groups: Record<string, T[]> = { Today: [], Yesterday: [], "Previous 7 days": [], Older: [] };
  for (const x of items) {
    const ms = toMs(when(x));
    groups[ms >= today ? "Today" : ms >= yesterday ? "Yesterday" : ms >= week ? "Previous 7 days" : "Older"]!.push(x);
  }
  return Object.entries(groups).filter(([, d]) => d.length).map(([title, data]) => ({ title, data }));
}

/** A chat preview without markdown syntax ("## 1. **Bold**" → "1. Bold"). */
export function plainPreview(raw: string): string {
  // A chat continued from a full one starts with the [VIXI CONTINUE] block (context UX-2): the preview is the person's words.
  // A list preview is often cut short mid-block: then it says what the chat is.
  if (/^\s*\[VIXI CONTINUE\]/.test(raw) && !continuedFrom(raw)) return tr("Continued from an earlier chat");
  const s = continuedFrom(raw)?.text ?? stripRecoveryNote(raw);
  if (isInternalPrompt(s)) return "Scheduled reminder";
  const tap = parseUiAction(s); // a live-card press: its label, not the raw "[card …]" line
  if (tap) return tap.label; // the server's preview is the first user message, which for a reminder is the platform's instructions
  const joined = parseConnectLine(s); // a Connect card's continuation turn: "Connected Google", not the raw "[connection …]" line
  if (joined) return lt("connChip", { name: joined.name });
  return s.replace(/```[\s\S]*?(```|$)/g, " ").replace(/!?\[([^\]]*)\]\([^)]*(\)|$)/g, "$1").replace(/[#>*_`~|]+/g, "").replace(/\$\$/g, "").replace(/\s+/g, " ").trim();
}

/** Plan status badge for a trial: calendar days left (protocol trialDaysLeft) → "ends today" / "ends tomorrow" / "N days left". */
export function trialLabel(days: number | null | undefined): string {
  const n = days ?? 0;
  return n <= 0 ? tr("Free trial · ends today") : n === 1 ? tr("Free trial · ends tomorrow") : trf("Free trial · {n} days left", { n });
}

/**
 * The first name for a greeting. A real name gives its first word; a name that is just the email's local part
 * ("jane.doe42", "jdoe") is tidied into a friendly one ("Jane") or, when it isn't a word, nothing at all.
 */
export function friendlyFirstName(name: string | null | undefined, email?: string | null): string {
  const raw = (name ?? "").trim();
  if (!raw) return "";
  const local = (email ?? "").split("@")[0]!.toLowerCase();
  const first = raw.split(/\s+/)[0]!;
  const handle = raw.includes("@") || (!!local && raw.toLowerCase() === local) || (!/\s/.test(raw) && /[._\d-]/.test(raw));
  if (!handle) return first;
  const parts = raw.split("@")[0]!.split(/[._\d-]+/).map((w) => w.replace(/[^\p{L}]/gu, "")).filter((w) => w.length >= 2);
  // Only a separated handle ("jane.doe42") has a first word we can trust; a bare run of letters is not a name.
  if (parts.length < 2 && !/[._-]/.test(raw)) return "";
  const word = parts[0] ?? "";
  return word ? word[0]!.toUpperCase() + word.slice(1).toLowerCase() : "";
}
