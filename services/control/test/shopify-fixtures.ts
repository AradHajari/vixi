// Shared setup for the Shopify engine tests: an app whose fetch is the mock Admin API, one user and one connected store.
import { createMockShopify, MOCK_SHOP, MOCK_TOKEN, type MockShopify, type MockShopifyOptions } from "@hermes/mock-shopify";
import type { ShopifyStore } from "@hermes/protocol";
import { setApprovalTiming } from "../src/services/shopify/approvals";
import { bindingFor } from "../src/services/shopify/stores";
import { callShopifyTool } from "../src/services/shopify/tools";
import type { ClientIdentity, ShopBinding, ToolContent } from "../src/services/shopify/types";
import { type FakeFetch, makeApp, signup, type TestApp } from "./helpers";

export const HERMES: ClientIdentity = { kind: "hermes", label: "Hermes" };
export const CLAUDE: ClientIdentity = { kind: "claude_code", label: "Claude Code" };
export const CODEX: ClientIdentity = { kind: "codex", label: "Codex" };

export const PRODUCT_UPDATE = "mutation Upd($product: ProductUpdateInput!) { productUpdate(product: $product) { product { id title descriptionHtml } userErrors { field message } } }";
export const TAGS_ADD = "mutation T($id: ID!, $tags: [String!]!) { tagsAdd(id: $id, tags: $tags) { node { id } userErrors { field message } } }";
export const PRODUCT_DELETE = "mutation D($input: ProductDeleteInput!) { productDelete(input: $input) { deletedProductId userErrors { field message } } }";

export type Fx = Awaited<ReturnType<typeof shopFixture>>;

export async function shopFixture(o: { mock?: MockShopifyOptions; env?: Record<string, string>; connect?: boolean } = {}) {
  const mock: MockShopify = createMockShopify({ seed: "demo", ...(o.mock ?? {}) });
  const t: TestApp = await makeApp({ env: o.env, fetch: mock.fetch as unknown as FakeFetch });
  const user = await signup(t);
  const userId = user.auth.user.id;
  let store: ShopifyStore | null = null;
  if (o.connect !== false) {
    const r = await t.app.inject({ method: "POST", url: "/v1/shopify/connect/token", headers: user.headers, payload: { shop: mock.shop, token: mock.token } });
    if (r.statusCode !== 201) throw new Error(`connect failed ${r.statusCode} ${r.body}`);
    store = r.json() as ShopifyStore;
  }
  const api = (method: "GET" | "POST" | "PATCH" | "DELETE", url: string, payload?: unknown) =>
    t.app.inject({ method, url, headers: user.headers, ...(payload !== undefined ? { payload: payload as never } : {}) });
  const binding = (): Promise<ShopBinding> => bindingFor(t.ctx, userId, { storeId: store!.id });
  const call = async (name: string, args: Record<string, unknown> = {}, client: ClientIdentity = HERMES): Promise<ToolContent> =>
    callShopifyTool(t.ctx, await binding(), client, name, args);
  const setMode = (approvalMode: ShopifyStore["approvalMode"], confirmHighRisk = false) => api("PATCH", `/v1/shopify/stores/${store!.id}`, { approvalMode, confirmHighRisk });
  /** Writes allowed without asking: full_auto, no high-risk confirmation. */
  const auto = () => setMode("full_auto", false);
  const mutate = (document: string, variables: Record<string, unknown>, extra: Record<string, unknown> = {}, client: ClientIdentity = HERMES) =>
    call("shopify_graphql_mutation", { document, variables, confirm_shop: mock.shop, reason: "test change", ...extra }, client);
  const firstProduct = () => mock.store.list("products")[0]!;
  return { t, mock, user, userId, store: store!, api, binding, call, setMode, auto, mutate, firstProduct, close: () => t.close() };
}

export const sc = (r: ToolContent) => r.structuredContent as Record<string, any>;

/** Approval waits advance the injected test clock instead of sleeping: a card nobody answers expires at once. */
export function expireApprovalsFast(t: TestApp, timeoutMs = 5_000) {
  setApprovalTiming({
    pollMs: 10, timeoutMs,
    sleep: async (ms) => { t.clock.advance(ms * 50); await new Promise((r) => setTimeout(r, 1)); },
  });
}
/** Real-time polling at 10 ms, long timeout: the test answers the card. */
export function livelyApprovals() { setApprovalTiming({ pollMs: 10, timeoutMs: 60_000, sleep: (ms) => new Promise((r) => setTimeout(r, ms)) }); }

export async function waitFor<T>(fn: () => Promise<T | null | undefined | false> | T | null | undefined | false, ms = 5_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 15));
  }
}

export { MOCK_SHOP, MOCK_TOKEN };
