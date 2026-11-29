// Helpers for the test-suite (not exported from index).
import { createMockShopify, type MockShopify, type MockShopifyOptions } from "./mock.js";
import { API_VERSION, MOCK_TOKEN } from "./util.js";

process.env.MOCK_SHOPIFY_STRICT_ENUMS = "1";

export const NOW = Date.parse("2026-10-19T12:00:00Z");

export function makeMock(opts: MockShopifyOptions = {}): MockShopify {
  return createMockShopify({ seed: "demo", now: () => NOW, ...opts });
}

export async function raw(mock: MockShopify, query: string, variables?: Record<string, unknown>, token: string | null = MOCK_TOKEN): Promise<{ status: number; headers: Headers; body: any }> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token) headers["x-shopify-access-token"] = token;
  const r = await mock.fetch(`https://${mock.shop}/admin/api/${API_VERSION}/graphql.json`, { method: "POST", headers, body: JSON.stringify({ query, variables }) });
  return { status: r.status, headers: r.headers, body: await r.json() };
}

/** Run and return `data`; throws on top-level errors. */
export async function gql<T = any>(mock: MockShopify, query: string, variables?: Record<string, unknown>): Promise<T> {
  const r = await raw(mock, query, variables);
  if (r.body.errors) throw new Error(`GraphQL errors: ${JSON.stringify(r.body.errors)}`);
  return r.body.data as T;
}

/** Run and return the whole body (data + errors) without throwing. */
export async function gqlBody(mock: MockShopify, query: string, variables?: Record<string, unknown>): Promise<any> {
  return (await raw(mock, query, variables)).body;
}

export const firstId = async (mock: MockShopify, root: string): Promise<string> => (await gql(mock, `{ ${root}(first: 1) { nodes { id } } }`))[root].nodes[0].id;
