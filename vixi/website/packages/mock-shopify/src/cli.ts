#!/usr/bin/env -S npx tsx
import { startMockShopifyServer } from "./server.js";
import { MOCK_SHOP, MOCK_TOKEN } from "./util.js";

const env = process.env;
const srv = await startMockShopifyServer({
  port: env.MOCK_SHOPIFY_PORT ? Number(env.MOCK_SHOPIFY_PORT) : 4020,
  host: env.MOCK_HOST ?? "127.0.0.1",
  shop: env.MOCK_SHOPIFY_SHOP ?? MOCK_SHOP,
  token: env.MOCK_SHOPIFY_TOKEN ?? MOCK_TOKEN,
  seed: env.MOCK_SHOPIFY_SEED === "empty" ? "empty" : "demo",
  oauth: env.SHOPIFY_CLIENT_SECRET ? { clientId: env.SHOPIFY_CLIENT_ID, clientSecret: env.SHOPIFY_CLIENT_SECRET } : undefined,
});
console.log(`mock-shopify: ${srv.graphqlUrl}  (token ${env.MOCK_SHOPIFY_TOKEN ?? MOCK_TOKEN})`);
const stop = async () => { await srv.close(); process.exit(0); };
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
