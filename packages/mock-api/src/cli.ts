#!/usr/bin/env -S npx tsx
import { createMockServer } from "./server";

const env = process.env;
const num = (k: string, d: number) => (env[k] ? Number(env[k]) : d);
const server = createMockServer({
  apiPort: num("MOCK_API_PORT", 4010),
  edgePort: num("MOCK_EDGE_PORT", 4011),
  host: env.MOCK_HOST ?? "127.0.0.1",
  provisionMs: num("MOCK_PROVISION_MS", 2500),
  wakeMs: num("MOCK_WAKE_MS", 2000),
  chunkMs: num("MOCK_CHUNK_MS", 35),
  deviceCodePolls: num("MOCK_DEVICE_CODE_POLLS", 2),
  paymentTtlMs: num("MOCK_PAYMENT_TTL_MS", 15 * 60_000),
  paymentCaptureMs: num("MOCK_PAYMENT_CAPTURE_MS", 400),
  adminEmails: (env.ADMIN_EMAILS ?? "admin@hermes.test").split(",").map((s) => s.trim()).filter(Boolean),
  features: { google: env.MOCK_GOOGLE === "1", apple: env.MOCK_APPLE === "1", magicLinkEmail: true },
  eduClasses: env.MOCK_EDU_CLASSES === "1",
  shopifyOAuth: env.MOCK_SHOPIFY_OAUTH === "1",
  telegramOwnBot: env.MOCK_TELEGRAM_OWN === "1",
  log: env.MOCK_LOG === "1",
});
const { apiUrl, edgeUrl } = await server.start();
console.log(`hermes mock-api: control ${apiUrl}  edge ${edgeUrl}  (admin: admin@hermes.test / admin-password)`);
const stop = async () => { await server.stop(); process.exit(0); };
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
