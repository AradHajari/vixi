// Shared setup for the agent-token / coding-task / shop-MCP tests: a store row (no Shopify traffic) and agent tokens.
import type { AgentKind } from "@hermes/protocol";
import { shopifyStores } from "../src/db/schema";
import { createAgent } from "../src/services/shopify/agents";
import type { ShopBinding } from "../src/services/shopify/types";
import type { TestApp } from "./helpers";

export async function seedStore(t: TestApp, userId: string, shop = "acme.myshopify.com") {
  const [row] = await t.ctx.db.insert(shopifyStores).values({
    userId, shop, name: "Acme", state: "connected", installKind: "custom_app_token", scopes: ["read_products", "write_products"], isDefault: true,
  }).returning();
  return row!;
}

export async function mint(t: TestApp, userId: string, storeId: string, kind: AgentKind = "claude_code", label = "Laptop") {
  const r = await createAgent(t.ctx, userId, storeId, { kind, label });
  return { id: r.agent.id, token: r.token, agent: r.agent, commands: r.commands };
}

export const bindingOf = (userId: string, storeId: string, shop = "acme.myshopify.com"): ShopBinding => ({
  storeId, userId, shop, apiVersion: "2026-04", scopes: null, approvalMode: "storefront", confirmHighRisk: false,
  getToken: async () => "shpat_test",
});
