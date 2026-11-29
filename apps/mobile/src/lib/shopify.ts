// Shopify Store Ops (docs/SHOPIFY.md): API wrapper, WebSocket frame reducers and the view-models the screens render.
// Everything below `shopifyApi` is pure so it can be unit tested without React Native (shopify.test.ts).
import type { ShopifyConfig, ShopifyRestorePlan, ShopifyRestoreResult } from "@hermes/client";
import {
  AGENT_LABELS, AGENT_TOKEN_PREFIX_LEN, SHOPIFY_APPROVAL_MODES, SHOPIFY_PROMPTS, SHOPIFY_TOOL_LABELS, looksLikeAdminToken, normalizeShopDomain, shopifyDomainStatus,
  type AgentCommands, type AgentConnection, type AgentKind, type CodingTask, type CodingTaskStatus, type ShopifyApproval, type ShopifyApprovalMode,
  type ShopifyChange, type ShopifyPromptCategory, type ShopifyStore,
} from "@hermes/protocol";
import type { Tone } from "./work";

export { looksLikeAdminToken, normalizeShopDomain };

// ---------- shared small helpers ----------
const ms = (v: string | null | undefined) => (v ? Date.parse(v) || 0 : 0);
export function upsertById<T extends { id: string }>(list: T[], item: T): T[] {
  const i = list.findIndex((x) => x.id === item.id);
  if (i < 0) return [item, ...list];
  const next = list.slice();
  next[i] = item;
  return next;
}
export const errorText = (e: unknown, fallback = "Something went wrong.") => (e instanceof Error && e.message ? e.message : fallback);
/** HermesApiError-like: status + code. */
export function apiCode(e: unknown): { status: number; code: string } {
  const o = (e ?? {}) as { status?: number; code?: string };
  return { status: typeof o.status === "number" ? o.status : 0, code: typeof o.code === "string" ? o.code : "" };
}
export const storeLabel = (s: Pick<ShopifyStore, "name" | "shop">) => s.name?.trim() || s.shop;

// ---------- connect ----------
export type ShopInput = { kind: "empty" } | { kind: "invalid"; message: string } | { kind: "ok"; shop: string };
export function checkShopInput(input: string): ShopInput {
  if (!input.trim()) return { kind: "empty" };
  const shop = normalizeShopDomain(input);
  return shop ? { kind: "ok", shop } : { kind: "invalid", message: "Use your store's address, like acme or acme.myshopify.com." };
}
/** Message for the connect step errors, honest about what to do next. */
export function connectErrorText(e: unknown): { text: string; useToken: boolean } {
  const { status, code } = apiCode(e);
  if (status === 501 || code === "not_configured") return { text: "One-tap connect isn't set up on this server yet. Use a custom app token instead.", useToken: true };
  if (status === 401 || status === 403 || code === "invalid_token") return { text: "Shopify rejected that token. Check that the custom app is installed and that you copied the Admin API access token.", useToken: true };
  return { text: errorText(e, "Couldn't connect that store."), useToken: false };
}

// ---------- health ----------
export interface DomainRow { id: string; label: string; ok: boolean; missing: string[] }
export interface HealthView {
  tone: Tone; icon: "checkmark-circle" | "warning" | "close-circle"; label: string; detail: string;
  checked: string; reconnect: boolean; domains: DomainRow[]; unknownScopes: boolean; missingCount: number;
}
export function healthView(s: ShopifyStore, now = Date.now()): HealthView {
  const domains = shopifyDomainStatus(s.scopes);
  const unknownScopes = s.scopes == null;
  const missingCount = s.missingScopes.length;
  const checked = s.lastCheckAt ? `Checked ${agoShort(s.lastCheckAt, now)}` : "Never checked";
  let tone: Tone = "ok"; let icon: HealthView["icon"] = "checkmark-circle"; let label = "Connected"; let detail = "Vixi can read and change this store.";
  if (s.state === "disconnected") {
    tone = "bad"; icon = "close-circle"; label = "Disconnected"; detail = "Vixi has no access to this store. Connect it again to use it.";
  } else if (s.state === "needs_attention" || s.lastCheckOk === false) {
    tone = "warn"; icon = "warning"; label = "Needs attention";
    detail = s.needsReconnect ? "Shopify no longer accepts this connection. Reconnect to restore access." : s.lastCheckError || "The last health check failed. Check again or reconnect.";
  } else if (s.needsReconnect || missingCount > 0) {
    tone = "warn"; icon = "warning"; label = "Needs new permissions";
    detail = `${missingCount || "Some"} permission${missingCount === 1 ? " is" : "s are"} missing, so some requests will fail. Reconnect to grant them.`;
  }
  return { tone, icon, label, detail, checked, reconnect: s.needsReconnect || s.state !== "connected" || missingCount > 0, domains, unknownScopes, missingCount };
}

export function agoShort(v: string | null | undefined, now = Date.now()): string {
  const t = ms(v);
  if (!t) return "";
  const d = Math.max(0, (now - t) / 1000);
  if (d < 60) return "just now";
  if (d < 3600) return `${Math.floor(d / 60)}m ago`;
  if (d < 86400) return `${Math.floor(d / 3600)}h ago`;
  if (d < 7 * 86400) return `${Math.floor(d / 86400)}d ago`;
  return new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}
/** "4:32 left", "12s left", "Expired". */
export function remainingText(expiresAt: string, now = Date.now()): string {
  const left = Math.floor((ms(expiresAt) - now) / 1000);
  if (left <= 0) return "Expired";
  const m = Math.floor(left / 60);
  return m >= 1 ? `${m}:${String(left % 60).padStart(2, "0")} left` : `${left}s left`;
}

// ---------- permission mode ----------
export interface ModeRow { value: ShopifyApprovalMode; label: string; description: string; selected: boolean }
export function modeRows(current: ShopifyApprovalMode): ModeRow[] {
  return SHOPIFY_APPROVAL_MODES.map((m) => ({ ...m, selected: m.value === current }));
}
/** The money-moves switch only means something in full_auto; elsewhere HIGH risk already asks. */
export function confirmHighRiskView(s: Pick<ShopifyStore, "approvalMode" | "confirmHighRisk">): { value: boolean; recommended: boolean; hint: string } {
  if (s.approvalMode === "full_auto") {
    return s.confirmHighRisk
      ? { value: true, recommended: true, hint: "Refunds, deletes and bulk changes still ask you first." }
      : { value: false, recommended: true, hint: "Recommended. Without it, refunds, deletes and bulk changes run without asking." };
  }
  return { value: true, recommended: false, hint: "In this mode money moves always ask." };
}

// ---------- launcher ----------
export interface LauncherCategory { id: string; label: string; icon: string; enabled: boolean; reason: string | null; prompts: string[] }
/** Categories whose domain scope is not granted are disabled with a reason (never hidden). `store` null = nothing connected. */
export function launcherView(store: Pick<ShopifyStore, "scopes"> | null, categories: ShopifyPromptCategory[] = SHOPIFY_PROMPTS): LauncherCategory[] {
  const status = new Map(shopifyDomainStatus(store?.scopes ?? null).map((d) => [d.id, d]));
  return categories.map((c) => {
    const known = !!store && store.scopes != null;
    const d = c.domain ? status.get(c.domain) : null;
    const enabled = !!store && (c.domain == null || !known || !!d?.ok);
    const reason = !store ? "Connect a store first." : !enabled ? `Needs permission for ${d?.label.toLowerCase() ?? c.label.toLowerCase()}. Reconnect to grant it.` : null;
    return { id: c.id, label: c.label, icon: c.icon, enabled, reason, prompts: c.prompts };
  });
}
/** lucide icon names from the shared contract → Ionicons glyphs. */
const ION: Record<string, string> = {
  "layout-dashboard": "grid-outline", package: "cube-outline", receipt: "receipt-outline", users: "people-outline", megaphone: "megaphone-outline",
  boxes: "layers-outline", "chart-line": "stats-chart-outline", settings: "settings-outline", store: "storefront-outline", database: "server-outline",
  pencil: "create-outline", download: "download-outline", history: "time-outline", "undo-2": "arrow-undo-outline", terminal: "terminal-outline",
};
export const ionIcon = (lucide: string): string => ION[lucide] ?? "ellipse-outline";
/** The prompt the launcher hands to a new chat: the store is named so Hermes picks the right one with several connected. */
export function launcherPrompt(prompt: string, store: Pick<ShopifyStore, "shop"> | null, storeCount: number): string {
  return store && storeCount > 1 ? `${prompt} (Store: ${store.shop})` : prompt;
}

// ---------- tool activity in chat ----------
export function shopifyToolLabel(name: string): { label: string; icon: string; write: boolean } | null {
  const bare = name.replace(/^mcp_|^hermes_/, "");
  const t = SHOPIFY_TOOL_LABELS[bare] ?? SHOPIFY_TOOL_LABELS[name];
  return t ? { label: t.label, icon: ionIcon(t.icon), write: !!t.write } : null;
}

// ---------- approvals ----------
export const isPendingApproval = (a: ShopifyApproval, now = Date.now()) => a.status === "pending" && ms(a.expiresAt) > now;
export function pendingApprovals(list: ShopifyApproval[], now = Date.now()): ShopifyApproval[] {
  return list.filter((a) => isPendingApproval(a, now)).sort((a, b) => (a.risk === b.risk ? ms(a.createdAt) - ms(b.createdAt) : a.risk === "high" ? -1 : 1));
}
/** Cards the UI shows: waiting ones, plus ones decided in the last few seconds so the answer is visible. */
export const DECIDED_VISIBLE_MS = 6_000;
export function visibleApprovals(list: ShopifyApproval[], now = Date.now()): ShopifyApproval[] {
  const decidedRecently = (a: ShopifyApproval) => (a.status === "approved" || a.status === "denied") && ms(a.decidedAt) > 0 && now - ms(a.decidedAt) < DECIDED_VISIBLE_MS;
  const waiting = pendingApprovals(list, now);
  return [...waiting, ...list.filter((a) => decidedRecently(a) && !waiting.some((w) => w.id === a.id))];
}
export interface ApprovalView {
  high: boolean; expired: boolean; decided: boolean; clientLine: string; whoLabel: string; remaining: string;
  /** HIGH needs a deliberate second step (and the phone's biometric check). */
  secondStep: boolean; riskLabel: string; warning: string | null; outcome: string | null; a11y: string;
}
/** Who made a change or asks for approval. The assistant is always shown as Vixi (older records are labelled "Hermes"). */
export function clientName(c: { kind: string; label: string }): string {
  return c.kind === "hermes" ? "Vixi" : c.label || c.kind;
}

export function approvalView(a: ShopifyApproval, now = Date.now()): ApprovalView {
  const high = a.risk === "high";
  const decided = a.status === "approved" || a.status === "denied";
  const expired = a.status === "expired" || a.status === "cancelled" || (a.status === "pending" && ms(a.expiresAt) <= now);
  const who = clientName(a.client);
  const outcome = a.status === "approved" ? "Approved" : a.status === "denied" ? "Denied" : a.status === "cancelled" ? "Cancelled" : expired ? "Expired" : null;
  return {
    high, expired, decided, whoLabel: who, clientLine: `${who} wants to`, remaining: remainingText(a.expiresAt, now), secondStep: high,
    riskLabel: high ? "High risk" : "Needs your OK",
    warning: high ? "This can move money, delete records or change many items at once. Some of it can't be undone." : null,
    outcome, a11y: `${high ? "High risk. " : ""}${who} wants to ${a.title}. ${a.shop}. ${outcome ?? remainingText(a.expiresAt, now)}`,
  };
}
/** Biometric check for HIGH risk on devices that have it; the web preview has none (second step still applies). */
export function needsBiometric(a: Pick<ShopifyApproval, "risk">, os: string): boolean {
  return a.risk === "high" && os !== "web";
}
export function decideErrorText(e: unknown): string {
  const { status } = apiCode(e);
  if (status === 404) return "This approval is gone. It may have been decided somewhere else.";
  if (status === 409) return "This approval was already decided or has expired.";
  return errorText(e, "Couldn't send your answer. Try again.");
}

// ---------- store state + WebSocket frames ----------
export interface ShopifyState {
  stores: ShopifyStore[] | null;
  approvals: ShopifyApproval[];
  agents: AgentConnection[];
  tasks: CodingTask[];
  changes: ShopifyChange[];
  config: ShopifyConfig | null;
  error: string | null;
}
export const initialShopify: ShopifyState = { stores: null, approvals: [], agents: [], tasks: [], changes: [], config: null, error: null };

export function sortChanges(list: ShopifyChange[]): ShopifyChange[] {
  return list.slice().sort((a, b) => b.seq - a.seq || ms(b.createdAt) - ms(a.createdAt));
}
/** Applies one `events` frame (`shopify_approval`, `shopify_store`, `shopify_agent`, `shopify_coding_task`, `shopify_change`). */
export function applyShopifyFrame(s: ShopifyState, kind: string, body: unknown): ShopifyState {
  if (!body || typeof body !== "object" || typeof (body as { id?: unknown }).id !== "string") return s;
  switch (kind) {
    case "shopify_approval": return { ...s, approvals: upsertById(s.approvals, body as ShopifyApproval) };
    case "shopify_store": {
      const st = body as ShopifyStore;
      const stores = upsertById(s.stores ?? [], st).map((x) => (st.isDefault && x.id !== st.id ? { ...x, isDefault: false } : x));
      return { ...s, stores };
    }
    case "shopify_agent": return { ...s, agents: upsertById(s.agents, body as AgentConnection) };
    case "shopify_coding_task": return { ...s, tasks: upsertById(s.tasks, body as CodingTask) };
    case "shopify_change": return { ...s, changes: sortChanges(upsertById(s.changes, body as ShopifyChange)) };
    default: return s;
  }
}
export const isShopifyFrame = (kind: string) => kind === "shopify_approval" || kind === "shopify_store" || kind === "shopify_agent" || kind === "shopify_coding_task" || kind === "shopify_change";
/** Merge a fetched list into the store keeping rows for other stores. */
export function mergeForStore<T extends { id: string; storeId: string }>(prev: T[], storeId: string, fresh: T[]): T[] {
  return [...fresh, ...prev.filter((x) => x.storeId !== storeId && !fresh.some((f) => f.id === x.id))];
}
export const defaultStore = (stores: ShopifyStore[] | null | undefined): ShopifyStore | null =>
  (stores ?? []).find((s) => s.isDefault) ?? (stores ?? []).find((s) => s.state === "connected") ?? (stores ?? [])[0] ?? null;
/** Stores sorted for the picker: default first, then needing attention, then name. */
export function sortStores(list: ShopifyStore[]): ShopifyStore[] {
  const rank = (s: ShopifyStore) => (s.isDefault ? 0 : s.state === "needs_attention" ? 1 : 2);
  return list.slice().sort((a, b) => rank(a) - rank(b) || storeLabel(a).localeCompare(storeLabel(b)));
}

// ---------- history ----------
export type ChangeTone = Tone;
export interface ChangeView {
  statusLabel: string; tone: Tone; who: string; when: string; canRestore: boolean; whyNot: string | null; high: boolean; summary: string | null;
}
export function changeView(c: ShopifyChange, now = Date.now()): ChangeView {
  const label: Record<ShopifyChange["status"], [string, Tone]> = {
    completed: ["Done", "ok"], restored: ["Restored", "accent"], pending: ["Running", "accent"], rejected: ["Rejected by Shopify", "bad"],
    denied: ["Denied", "dim"], ambiguous: ["Unclear result", "warn"],
  };
  const [statusLabel, tone] = label[c.status];
  const recorded = c.entries.filter((e) => e.operation !== "other");
  const restorable = recorded.length > 0 && recorded.some((e) => e.restorable);
  const canRestore = c.status === "completed" && restorable;
  const whyNot = canRestore ? null
    : c.status !== "completed" ? null
    : recorded.length === 0 ? "Recorded, but no before/after snapshot exists for this kind of change."
    : recorded.find((e) => !e.restorable)?.note ?? "Recorded, cannot be restored automatically.";
  const first = c.entries[0];
  return {
    statusLabel, tone, who: clientName(c.client), when: agoShort(c.createdAt, now), canRestore, whyNot, high: c.risk === "high",
    summary: c.userErrors[0]?.message ?? (first ? `${first.type}: ${first.label}${c.entries.length > 1 ? ` and ${c.entries.length - 1} more` : ""}` : null),
  };
}
const OP: Record<string, string> = { create: "Delete the created", update: "Put back", delete: "Recreate", other: "Revert" };
type PlanLike = Pick<ShopifyRestorePlan, "changes">;
const planSteps = (r: Partial<PlanLike>) => (r.changes ?? []).flatMap((c) => c.steps ?? []);
/** The steps a restore would run (newest change first), from the server's plan (`changes[].steps`). */
export function restoreSteps(r: Partial<PlanLike>): string[] {
  return planSteps(r).filter((s) => s.action !== "conflict")
    .map((s) => [`${OP[s.operation] ?? "Revert"} ${s.label}`, s.note].filter(Boolean).join(". ")).filter(Boolean);
}
/** Records edited since the change: restoring them needs `force`. */
export function restoreConflicts(r: Partial<PlanLike>): string[] {
  return planSteps(r).filter((s) => s.action === "conflict").map((s) => s.note || s.label).filter(Boolean);
}
export const isRestorePlan = (r: ShopifyRestoreResult): r is ShopifyRestorePlan => r.dryRun === true;

// ---------- coding agents ----------
export interface AgentView { dot: Tone; text: string; seen: string; revoked: boolean; title: string; a11y: string }
export function agentView(a: AgentConnection, now = Date.now()): AgentView {
  const revoked = !!a.revokedAt;
  const title = a.label?.trim() || AGENT_LABELS[a.kind];
  const seen = a.lastSeenAt ? `Last seen ${agoShort(a.lastSeenAt, now)}${a.lastToolName ? ` (${a.lastToolName})` : ""}` : "Not connected yet";
  const text = revoked ? "Revoked" : a.connected ? "Connected" : a.lastSeenAt ? "Offline" : "Waiting for first use";
  const dot: Tone = revoked ? "bad" : a.connected ? "ok" : "dim";
  return { dot, text, seen, revoked, title, a11y: `${title}, ${AGENT_LABELS[a.kind]}, ${text}. ${seen}.` };
}
export const activeAgents = (list: AgentConnection[], storeId: string) => list.filter((a) => a.storeId === storeId && !a.revokedAt);
export function agentKindSummary(list: AgentConnection[], storeId: string): Array<{ kind: AgentKind; label: string; connected: boolean; count: number }> {
  return (["claude_code", "codex"] as const).map((kind) => {
    const mine = activeAgents(list, storeId).filter((a) => a.kind === kind);
    return { kind, label: AGENT_LABELS[kind], connected: mine.some((a) => a.connected), count: mine.length };
  });
}
export const maskToken = (t: string) => (t.length <= AGENT_TOKEN_PREFIX_LEN ? "•".repeat(t.length) : `${t.slice(0, AGENT_TOKEN_PREFIX_LEN)}${"•".repeat(16)}`);
/** Mask the token inside a copyable command so the screen never shows it until the user taps Reveal. */
export const maskCommand = (cmd: string, token: string) => (token ? cmd.split(token).join(maskToken(token)) : cmd);
export interface CommandRow { id: "url" | "env" | "claude_code" | "codex"; label: string; text: string }
export function commandRows(c: AgentCommands, kind: AgentKind | null = null): CommandRow[] {
  const rows: CommandRow[] = [
    { id: "url", label: "Server URL", text: c.url },
    { id: "env", label: "Environment variable", text: c.env },
    { id: "claude_code", label: "Claude Code", text: c.claude_code },
    { id: "codex", label: "Codex", text: c.codex },
  ];
  // The CLI the user is connecting goes first; both stay available.
  return kind ? [...rows.filter((r) => r.id === kind), ...rows.filter((r) => r.id !== kind)] : rows;
}
const TASK_LABEL: Record<CodingTaskStatus, [string, Tone]> = {
  queued: ["Waiting for an agent", "dim"], claimed: ["Working", "accent"], done: ["Done", "ok"], failed: ["Failed", "bad"], cancelled: ["Cancelled", "dim"],
};
export function taskView(t: CodingTask, now = Date.now()) {
  const [statusLabel, tone] = TASK_LABEL[t.status];
  const open = t.status === "queued" || t.status === "claimed";
  const last = t.progress[t.progress.length - 1];
  return {
    statusLabel, tone, open, canCancel: open,
    line: t.status === "failed" ? t.error ?? "Failed" : t.status === "done" ? t.result ?? "Finished" : last?.text ?? (t.claimedBy ? `${t.claimedBy.label} is on it` : "Queued"),
    when: agoShort(t.createdAt, now), agent: t.claimedBy?.label ?? (t.preferredKind ? AGENT_LABELS[t.preferredKind] : "Any connected agent"),
  };
}
export const tasksFor = (list: CodingTask[], storeId: string) =>
  list.filter((t) => t.storeId === storeId).sort((a, b) => Number(taskView(b).open) - Number(taskView(a).open) || ms(b.createdAt) - ms(a.createdAt));
