import type { FastifyBaseLogger } from "fastify";
import type { Redis } from "ioredis";
import type { Db } from "./db";
import type { InstanceDriver } from "./drivers/types";
import type { EmailTransport } from "./services/email";
import type { Env } from "./env";
import type { Events } from "./lib/events";
import type { Orchestrator } from "./services/orchestrator";
import type { BillingProvider } from "@closed";
import type { PaymentProcessor } from "./services/processor";
import type { Vault } from "./services/vault";
import type { EduServices } from "./services/edu/deps";
import type { BlobStore } from "./services/blobs";

export interface Clock { now(): number }
export const systemClock: Clock = { now: () => Date.now() };

export interface Ctx {
  env: Env;
  db: Db;
  redis: Redis;
  /** Shared non-blocking Redis connection (maxRetriesPerRequest: null) reused by all BullMQ Queue producers (BE-11). */
  bullRedis?: () => Redis;
  driver: InstanceDriver;
  clock: Clock;
  events: Events;
  vault: Vault;
  email: EmailTransport;
  fetch: typeof fetch;
  log: FastifyBaseLogger;
  orchestrator: Orchestrator;
  /** null when payments are not configured. */
  processor: PaymentProcessor | null;
  /** Stripe Billing for Hermes plans (null when payments are not configured). */
  billing: BillingProvider | null;
  /** Education: models, PDF renderer, grading queue, LMS (services/edu/deps.ts). */
  edu: EduServices;
  /** Shared blob store (services/blobs.ts): fs in dev, R2 in production. */
  blobs: BlobStore;
  /** Trust anchors (PEM) for App Store JWS; unset = Apple Root CA G3 (services/iap/apple-root.ts). Tests set their own. */
  appleRootCAs?: string[];
}
