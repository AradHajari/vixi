// Settings → Usage (docs/BILLING.md "Usage and cost"): what each person's Vixi cost, by kind of work, per day, per chat /
// automation and per model tier. Personal accounts see their own; in an organization, roles with `usage.read` see every
// member (and AI teammate) and can open one. Amounts are in `currency` (CAD at the Bank of Canada rate; USD when no
// rate is available). Model ids never appear: only the friendly tiers ("Best" / "Fast", image, search & memory).
import { mergeRolePermissions } from "./org.ts";

/** Kinds of work a charge belongs to, in display order. */
export const USAGE_CATEGORIES = ["chat", "helpers", "automations", "browser", "tools", "files", "voice", "images", "other"] as const;
export type UsageCategory = (typeof USAGE_CATEGORIES)[number];
export const isUsageCategory = (v: unknown): v is UsageCategory => typeof v === "string" && (USAGE_CATEGORIES as readonly string[]).includes(v);

/** Model tier of a charge: `smart` / `fast` are the chat tiers (models.ts), `image` = image generation, `embed` = search &
 *  memory indexing, `other` = anything else (a paid tool, an unpriced model). */
export const USAGE_TIERS = ["smart", "fast", "image", "embed", "other"] as const;
export type UsageTier = (typeof USAGE_TIERS)[number];

/** Selectable ranges; `period` = the current billing period (this month without a plan). Days are in the viewer's time zone. */
export const USAGE_RANGES = ["period", "7d", "30d", "90d", "this_month", "last_month"] as const;
export type UsageRange = (typeof USAGE_RANGES)[number];
export const isUsageRange = (v: unknown): v is UsageRange => typeof v === "string" && (USAGE_RANGES as readonly string[]).includes(v);

/** Categories nothing records a cost for yet (shown as "not metered yet", never as a silent zero). */
export const UNMETERED_CATEGORIES: readonly UsageCategory[] = ["browser", "tools", "voice"];

/** Permission to see every member's usage in an organization. */
export const USAGE_READ = "usage.read";
mergeRolePermissions({ owner: [USAGE_READ], admin: [USAGE_READ], billing_admin: [USAGE_READ], school_admin: [USAGE_READ] });

export interface UsageQuery { range?: UsageRange; /** IANA zone for day boundaries (default UTC). */ tz?: string }

export interface UsageCostTotals {
  cost: number; requests: number; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number;
  /** Images generated (and other per-unit charges). */
  units: number;
}

export interface UsageSlice<K extends string> { key: K; cost: number; requests: number; /** 0..1 of the range's cost. */ share: number }

export interface UsageCostDay { date: string; cost: number; requests: number; byCategory: Partial<Record<UsageCategory, number>> }

/** A chat, an automation, or a set of helpers, by cost. `title` null = untitled or since deleted. */
export interface UsageTopItem { kind: "chat" | "automation" | "helpers"; id: string; title: string | null; cost: number; requests: number; lastAt: string }

export interface UsageSummary {
  range: { key: UsageRange; from: string; to: string; days: number; tz: string };
  currency: "CAD" | "USD";
  totals: UsageCostTotals;
  /** The same length of time just before `from` (for "up 12 % on the previous 30 days"). */
  previous: { cost: number };
  /** Every category, display order, zeros included. */
  byCategory: Array<UsageSlice<UsageCategory>>;
  /** Tiers with any use, most expensive first. */
  byTier: Array<UsageSlice<UsageTier>>;
  /** One point per day of the range, oldest first. */
  daily: UsageCostDay[];
  top: { chats: UsageTopItem[]; automations: UsageTopItem[] };
  /** Categories with no metering yet (UNMETERED_CATEGORIES). */
  unmetered: UsageCategory[];
  /** When the last copy from the model meter finished (null = never). */
  syncedAt: string | null;
}

/** One line of the detail table: one day × kind of work × tier × chat/automation. */
export interface UsageItem {
  date: string; category: UsageCategory; tier: UsageTier;
  ref: { kind: "chat" | "automation" | "helpers" | "none"; id: string | null; title: string | null };
  requests: number; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; units: number; cost: number;
  /** Set in an organization view (whose line it is). */
  userId?: string;
}

export interface UsageItems { items: UsageItem[]; currency: "CAD" | "USD"; nextCursor: string | null }

export interface OrgUsageMember {
  userId: string; name: string; email: string | null; kind: "person" | "teammate"; role: string | null;
  cost: number; requests: number; share: number; byCategory: Partial<Record<UsageCategory, number>>;
}

/** `GET /v1/orgs/current/usage`: the whole organization, plus one line per member (everyone, zeros included). */
export interface OrgUsageSummary extends UsageSummary { members: OrgUsageMember[] }

/** The query string for a usage request. */
export function usageQueryString(q: UsageQuery & { cursor?: string | null; limit?: number } = {}): string {
  const p = new URLSearchParams();
  if (q.range) p.set("range", q.range);
  if (q.tz) p.set("tz", q.tz);
  if (q.cursor) p.set("cursor", q.cursor);
  if (q.limit) p.set("limit", String(q.limit));
  const s = p.toString();
  return s ? `?${s}` : "";
}
