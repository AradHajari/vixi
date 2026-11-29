import { agentCommands, type AgentConnection, type CodingTask, type ShopifyApproval, type ShopifyChange, type ShopifyStore } from "@hermes/protocol";
import { describe, expect, it } from "vitest";
import {
  agentKindSummary, agentView, applyShopifyFrame, approvalView, changeView, checkShopInput, commandRows, confirmHighRiskView, connectErrorText, defaultStore,
  healthView, initialShopify, isShopifyFrame, launcherPrompt, launcherView, maskCommand, maskToken, mergeForStore, modeRows, needsBiometric, pendingApprovals,
  remainingText, restoreConflicts, restoreSteps, shopifyToolLabel, sortStores, taskView, tasksFor, upsertById, visibleApprovals,
} from "./shopify";

const NOW = Date.parse("2026-10-19T12:00:00Z");
const iso = (secondsFromNow: number) => new Date(NOW + secondsFromNow * 1000).toISOString();

const store = (o: Partial<ShopifyStore> = {}): ShopifyStore => ({
  id: "st1", shop: "acme.myshopify.com", name: "Acme", state: "connected", isDefault: true, installKind: "oauth", scopes: ["write_products", "write_orders", "write_customers"],
  missingScopes: [], needsReconnect: false, plan: "Basic", currency: "USD", approvalMode: "storefront", confirmHighRisk: true,
  lastCheckAt: iso(-120), lastCheckOk: true, lastCheckError: null, createdAt: iso(-86400), ...o,
});
const approval = (o: Partial<ShopifyApproval> = {}): ShopifyApproval => ({
  id: "ap1", storeId: "st1", shop: "acme.myshopify.com", client: { kind: "claude_code", label: "Claude Code" }, title: "Update price of Blue Hat", risk: "normal",
  reason: "Sale", details: ["Price 20.00 to 15.00"], status: "pending", createdAt: iso(-30), expiresAt: iso(250), decidedAt: null, ...o,
});
const change = (o: Partial<ShopifyChange> = {}): ShopifyChange => ({
  id: "c1", storeId: "st1", shop: "acme.myshopify.com", seq: 1, client: { kind: "hermes", label: "Hermes" }, title: "Update Blue Hat", reason: "", risk: "normal",
  operationName: null, fields: ["productUpdate"], status: "completed", approval: "not_required", userErrors: [],
  entries: [{ resource: "gid://shopify/Product/1", type: "Product", label: "Blue Hat", operation: "update", restorable: true, note: null }],
  restoreOf: null, createdAt: iso(-600), finishedAt: iso(-599), ...o,
});
const agent = (o: Partial<AgentConnection> = {}): AgentConnection => ({
  id: "ag1", storeId: "st1", shop: "acme.myshopify.com", kind: "claude_code", label: "Claude Code", tokenPrefix: "tvx_sa_AbCde", createdAt: iso(-3600),
  lastSeenAt: iso(-20), lastToolName: "shopify_graphql_query", revokedAt: null, connected: true, ...o,
});
const task = (o: Partial<CodingTask> = {}): CodingTask => ({
  id: "t1", storeId: "st1", shop: "acme.myshopify.com", title: "Fix theme header", brief: "Make the header sticky", preferredKind: "claude_code", status: "queued",
  claimedBy: null, progress: [], result: null, error: null, createdAt: iso(-90), claimedAt: null, finishedAt: null, ...o,
});

describe("connect", () => {
  it("normalizes the shop domain and explains bad input", () => {
    expect(checkShopInput("")).toEqual({ kind: "empty" });
    expect(checkShopInput("  Acme ")).toEqual({ kind: "ok", shop: "acme.myshopify.com" });
    expect(checkShopInput("https://acme.myshopify.com/admin")).toEqual({ kind: "ok", shop: "acme.myshopify.com" });
    expect(checkShopInput("evil.com")).toMatchObject({ kind: "invalid" });
    expect(checkShopInput("a b")).toMatchObject({ kind: "invalid" });
  });
  it("sends users to the token path when OAuth is not configured or the token is rejected", () => {
    expect(connectErrorText({ status: 501, code: "not_configured" })).toMatchObject({ useToken: true });
    expect(connectErrorText({ status: 401, message: "no" })).toMatchObject({ useToken: true });
    expect(connectErrorText(new Error("boom"))).toEqual({ text: "boom", useToken: false });
  });
});

describe("health view", () => {
  it("connected store: ok, with last check time and all domains from the granted scopes", () => {
    const v = healthView(store(), NOW);
    expect(v).toMatchObject({ tone: "ok", icon: "checkmark-circle", label: "Connected", checked: "Checked 2m ago", reconnect: false, missingCount: 0 });
    const by = Object.fromEntries(v.domains.map((d) => [d.id, d.ok]));
    expect(by).toMatchObject({ catalog: true, orders: true, customers: true, marketing: false, inventory: false });
    expect(v.domains).toHaveLength(11);
  });
  it("revoked / failing checks need attention and offer Reconnect", () => {
    const v = healthView(store({ state: "needs_attention", needsReconnect: true, lastCheckOk: false, lastCheckError: "401" }), NOW);
    expect(v).toMatchObject({ tone: "warn", label: "Needs attention", reconnect: true });
    expect(v.detail).toMatch(/Reconnect/);
  });
  it("missing scopes ask to reconnect for new permissions, disconnected is bad, never checked says so", () => {
    expect(healthView(store({ missingScopes: ["write_themes", "write_files"] }), NOW)).toMatchObject({ label: "Needs new permissions", reconnect: true, missingCount: 2 });
    expect(healthView(store({ state: "disconnected" }), NOW)).toMatchObject({ tone: "bad", icon: "close-circle" });
    expect(healthView(store({ lastCheckAt: null, scopes: null }), NOW)).toMatchObject({ checked: "Never checked", unknownScopes: true });
  });
});

describe("permission mode", () => {
  it("lists the three modes with the selected one", () => {
    const rows = modeRows("full_auto");
    expect(rows.map((r) => r.value)).toEqual(["all_mutations", "storefront", "full_auto"]);
    expect(rows.filter((r) => r.selected).map((r) => r.value)).toEqual(["full_auto"]);
  });
  it("recommends confirming money moves in Don't ask, and says it always asks elsewhere", () => {
    expect(confirmHighRiskView({ approvalMode: "full_auto", confirmHighRisk: false })).toMatchObject({ value: false, recommended: true });
    expect(confirmHighRiskView({ approvalMode: "full_auto", confirmHighRisk: true })).toMatchObject({ value: true, recommended: true });
    expect(confirmHighRiskView({ approvalMode: "storefront", confirmHighRisk: false })).toMatchObject({ value: true, recommended: false });
  });
});

describe("launcher", () => {
  it("disables categories whose scope is missing, with a reason, but keeps them listed", () => {
    const v = launcherView(store({ scopes: ["write_products"] }));
    expect(v).toHaveLength(8);
    const by = Object.fromEntries(v.map((c) => [c.id, c]));
    expect(by.overview!.enabled).toBe(true);
    expect(by.products!.enabled).toBe(true);
    expect(by.orders).toMatchObject({ enabled: false });
    expect(by.orders!.reason).toMatch(/Reconnect/);
    expect(v.every((c) => c.prompts.length >= 3)).toBe(true);
  });
  it("enables everything when scopes are unknown, nothing without a store", () => {
    expect(launcherView(store({ scopes: null })).every((c) => c.enabled)).toBe(true);
    const none = launcherView(null);
    expect(none.every((c) => !c.enabled && c.reason === "Connect a store first.")).toBe(true);
  });
  it("names the store in the prompt only when several are connected", () => {
    expect(launcherPrompt("Show sales", store(), 1)).toBe("Show sales");
    expect(launcherPrompt("Show sales", store(), 2)).toBe("Show sales (Store: acme.myshopify.com)");
  });
});

describe("tool labels", () => {
  it("maps Shopify tools to plain labels and flags writes", () => {
    expect(shopifyToolLabel("shopify_graphql_mutation")).toMatchObject({ label: "Changing the store", write: true });
    expect(shopifyToolLabel("hermes_shopify_store_overview")).toMatchObject({ label: "Reading the store overview", write: false });
    expect(shopifyToolLabel("version_restore")?.icon).toBe("arrow-undo-outline");
    expect(shopifyToolLabel("web_search")).toBeNull();
  });
});

describe("approvals", () => {
  it("HIGH needs a second step and biometrics on a phone; the web preview has no biometrics", () => {
    const hi = approvalView(approval({ risk: "high", title: "Refund $24.00 on order #1042" }), NOW);
    expect(hi).toMatchObject({ high: true, secondStep: true, riskLabel: "High risk", clientLine: "Claude Code wants to" });
    expect(hi.warning).toMatch(/money/);
    expect(hi.a11y).toMatch(/^High risk\./);
    const lo = approvalView(approval(), NOW);
    expect(lo).toMatchObject({ high: false, secondStep: false, warning: null, remaining: "4:10 left" });
    expect(needsBiometric({ risk: "high" }, "android")).toBe(true);
    expect(needsBiometric({ risk: "high" }, "ios")).toBe(true);
    expect(needsBiometric({ risk: "high" }, "web")).toBe(false);
    expect(needsBiometric({ risk: "normal" }, "android")).toBe(false);
  });
  it("outcomes: approved, denied and expired are labelled", () => {
    expect(approvalView(approval({ status: "approved" }), NOW).outcome).toBe("Approved");
    expect(approvalView(approval({ status: "denied" }), NOW).outcome).toBe("Denied");
    expect(approvalView(approval({ expiresAt: iso(-1) }), NOW)).toMatchObject({ expired: true, outcome: "Expired" });
    expect(remainingText(iso(42), NOW)).toBe("42s left");
    expect(remainingText(iso(-5), NOW)).toBe("Expired");
  });
  it("pending list drops expired, puts HIGH first, then oldest first", () => {
    const list = [
      approval({ id: "a", createdAt: iso(-10) }), approval({ id: "b", risk: "high", createdAt: iso(-5) }), approval({ id: "c", createdAt: iso(-50) }),
      approval({ id: "d", expiresAt: iso(-1) }), approval({ id: "e", status: "approved" }),
    ];
    expect(pendingApprovals(list, NOW).map((a) => a.id)).toEqual(["b", "c", "a"]);
  });
  it("keeps a just-decided card visible for a few seconds, then drops it", () => {
    const decided = approval({ id: "x", status: "approved", decidedAt: iso(-2) });
    const old = approval({ id: "y", status: "denied", decidedAt: iso(-60) });
    expect(visibleApprovals([decided, old, approval()], NOW).map((a) => a.id)).toEqual(["ap1", "x"]);
  });
});

describe("realtime frames", () => {
  it("upserts approvals once per id and updates them in place", () => {
    let s = applyShopifyFrame(initialShopify, "shopify_approval", approval());
    s = applyShopifyFrame(s, "shopify_approval", approval({ id: "ap2" }));
    s = applyShopifyFrame(s, "shopify_approval", approval({ status: "approved" }));
    expect(s.approvals.map((a) => `${a.id}:${a.status}`)).toEqual(["ap2:pending", "ap1:approved"]);
  });
  it("store frames keep a single default; agent, task and change frames upsert; junk is ignored", () => {
    let s = applyShopifyFrame({ ...initialShopify, stores: [store()] }, "shopify_store", store({ id: "st2", shop: "b.myshopify.com", isDefault: true }));
    expect(s.stores!.map((x) => `${x.id}:${x.isDefault}`).sort()).toEqual(["st1:false", "st2:true"]);
    s = applyShopifyFrame(s, "shopify_agent", agent());
    s = applyShopifyFrame(s, "shopify_agent", agent({ connected: false }));
    expect(s.agents).toHaveLength(1);
    expect(s.agents[0]!.connected).toBe(false);
    s = applyShopifyFrame(s, "shopify_coding_task", task());
    s = applyShopifyFrame(s, "shopify_change", change({ id: "c1", seq: 1 }));
    s = applyShopifyFrame(s, "shopify_change", change({ id: "c2", seq: 2 }));
    expect(s.changes.map((c) => c.id)).toEqual(["c2", "c1"]);
    expect(applyShopifyFrame(s, "shopify_approval", null)).toBe(s);
    expect(applyShopifyFrame(s, "shopify_approval", { nope: 1 })).toBe(s);
    expect(applyShopifyFrame(s, "payment", approval())).toBe(s);
    expect(isShopifyFrame("shopify_change")).toBe(true);
    expect(isShopifyFrame("payment")).toBe(false);
  });
  it("small list helpers", () => {
    expect(upsertById([{ id: "a", v: 1 }], { id: "b", v: 2 }).map((x) => x.id)).toEqual(["b", "a"]);
    const merged = mergeForStore([agent({ id: "old", storeId: "st1" }), agent({ id: "other", storeId: "st2" })], "st1", [agent({ id: "new", storeId: "st1" })]);
    expect(merged.map((a) => a.id)).toEqual(["new", "other"]);
    expect(defaultStore([store({ id: "x", isDefault: false }), store({ id: "y", isDefault: true })])?.id).toBe("y");
    expect(defaultStore([])).toBeNull();
    expect(sortStores([store({ id: "b", isDefault: false, name: "Zed" }), store({ id: "c", isDefault: false, state: "needs_attention", name: "Mid" }), store({ id: "a", name: "Zzz" })]).map((s) => s.id)).toEqual(["a", "c", "b"]);
  });
});

describe("history", () => {
  it("completed, restorable changes can be restored; others say why not", () => {
    expect(changeView(change(), NOW)).toMatchObject({ statusLabel: "Done", tone: "ok", canRestore: true, who: "Vixi", when: "10m ago", whyNot: null });
    expect(changeView(change({ entries: [] }), NOW)).toMatchObject({ canRestore: false });
    expect(changeView(change({ entries: [] }), NOW).whyNot).toMatch(/no before\/after/);
    const del = changeView(change({ entries: [{ resource: "g", type: "Product", label: "Hat", operation: "delete", restorable: false, note: "recorded, cannot be recreated with the same id" }] }), NOW);
    expect(del).toMatchObject({ canRestore: false });
    expect(del.whyNot).toMatch(/cannot be recreated/);
    expect(changeView(change({ status: "restored" }), NOW)).toMatchObject({ canRestore: false, whyNot: null, tone: "accent" });
    expect(changeView(change({ risk: "high", userErrors: [{ message: "Bad input" }] }), NOW)).toMatchObject({ high: true, summary: "Bad input" });
  });
  it("turns the server's restore plan (changes[].steps) into readable steps and conflicts", () => {
    const plan = {
      dryRun: true as const, wouldRestore: 2, conflicts: 1, message: "",
      changes: [
        { id: "c2", seq: 2, title: "Price", steps: [
          { resource: "gid://shopify/Product/1", label: "Blue Hat", operation: "update" as const, action: "restore" as const },
          { resource: "gid://shopify/Product/3", label: "Green Hat", operation: "update" as const, action: "conflict" as const, note: "Price is now 17.00" },
        ] },
        { id: "c1", seq: 1, title: "Create", steps: [
          { resource: "gid://shopify/Product/2", label: "Red Hat", operation: "create" as const, action: "restore" as const, note: "Only if nobody edited it" },
          { resource: "gid://shopify/Product/4", label: "Grey Hat", operation: "update" as const, action: "conflict" as const },
        ] },
      ],
    };
    expect(restoreSteps(plan)).toEqual(["Put back Blue Hat", "Delete the created Red Hat. Only if nobody edited it"]);
    expect(restoreConflicts(plan)).toEqual(["Price is now 17.00", "Grey Hat"]);
    expect(restoreSteps({})).toEqual([]);
    expect(restoreConflicts({})).toEqual([]);
  });
});

describe("coding agents", () => {
  it("status is text first: connected, offline, waiting, revoked", () => {
    expect(agentView(agent(), NOW)).toMatchObject({ dot: "ok", text: "Connected", seen: "Last seen just now (shopify_graphql_query)" });
    expect(agentView(agent({ connected: false, lastSeenAt: iso(-3600) }), NOW)).toMatchObject({ dot: "dim", text: "Offline" });
    expect(agentView(agent({ connected: false, lastSeenAt: null }), NOW)).toMatchObject({ text: "Waiting for first use", seen: "Not connected yet" });
    expect(agentView(agent({ revokedAt: iso(-5), connected: false }), NOW)).toMatchObject({ dot: "bad", text: "Revoked", revoked: true });
  });
  it("summarizes Claude Code and Codex per store, ignoring revoked connections", () => {
    const list = [agent(), agent({ id: "ag2", kind: "codex", connected: false }), agent({ id: "ag3", kind: "codex", revokedAt: iso(-1), connected: true }), agent({ id: "ag4", storeId: "st9" })];
    expect(agentKindSummary(list, "st1")).toEqual([
      { kind: "claude_code", label: "Claude Code", connected: true, count: 1 },
      { kind: "codex", label: "Codex", connected: false, count: 1 },
    ]);
  });
  it("masks the token and the commands that contain it, and puts the chosen CLI first", () => {
    const token = "tvx_sa_" + "A".repeat(43);
    expect(maskToken(token)).toBe("tvx_sa_AAAAA" + "•".repeat(16));
    expect(maskToken(token)).not.toContain("AAAAAA");
    const c = agentCommands("https://api.tavix.dev/", token);
    expect(maskCommand(c.claude_code, token)).not.toContain(token);
    expect(maskCommand(c.claude_code, token)).toContain("claude mcp add");
    const rows = commandRows(c, "codex");
    expect(rows.map((r) => r.id)).toEqual(["codex", "url", "env", "claude_code"]);
    expect(rows.find((r) => r.id === "codex")!.text).toMatch(/^codex mcp add tavix-shop --url https:\/\/api\.tavix\.dev\/mcp\/shopify/);
    expect(rows.find((r) => r.id === "env")!.text).toBe(`export TAVIX_SHOP_TOKEN=${token}`);
    expect(commandRows(c).map((r) => r.id)).toEqual(["url", "env", "claude_code", "codex"]);
  });
  it("delegated tasks: open ones first, cancellable only while queued or running", () => {
    expect(taskView(task(), NOW)).toMatchObject({ statusLabel: "Waiting for an agent", open: true, canCancel: true, agent: "Claude Code" });
    expect(taskView(task({ status: "claimed", claimedBy: { id: "ag1", kind: "codex", label: "Codex" }, progress: [{ at: iso(-5), text: "Editing header.liquid" }] }), NOW))
      .toMatchObject({ statusLabel: "Working", line: "Editing header.liquid", agent: "Codex" });
    expect(taskView(task({ status: "failed", error: "agent_lost" }), NOW)).toMatchObject({ tone: "bad", line: "agent_lost", canCancel: false });
    const list = [task({ id: "done", status: "done", createdAt: iso(-10) }), task({ id: "open", createdAt: iso(-500) }), task({ id: "other", storeId: "st2" })];
    expect(tasksFor(list, "st1").map((t) => t.id)).toEqual(["open", "done"]);
  });
});
