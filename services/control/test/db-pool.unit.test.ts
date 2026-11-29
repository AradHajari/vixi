// BE-10 unit test: verify Postgres pool tuning defaults, custom overrides, and env parsing.
import { describe, expect, it } from "vitest";
import { buildPoolOptions } from "../src/db";
import { loadEnv } from "../src/env";

describe("BE-10 Postgres pool tuning", () => {
  it("applies tuned pool defaults and supports custom overrides", () => {
    const def = buildPoolOptions();
    expect(def.max).toBe(25);
    expect(def.idle_timeout).toBe(30);
    expect(def.max_lifetime).toBe(1800);
    expect(def.connect_timeout).toBe(10);
    expect(def.connection).toEqual({ statement_timeout: 15_000 });

    const custom = buildPoolOptions({
      max: 40,
      idleTimeoutSec: 60,
      maxLifetimeSec: 3600,
      connectTimeoutSec: 5,
      statementTimeoutMs: 0,
    });
    expect(custom.max).toBe(40);
    expect(custom.idle_timeout).toBe(60);
    expect(custom.max_lifetime).toBe(3600);
    expect(custom.connect_timeout).toBe(5);
    expect("connection" in custom).toBe(false);
  });

  it("parses DB_POOL_* env vars with sensible defaults", () => {
    const base = {
      DATABASE_URL: "postgres://postgres:test@127.0.0.1:55432/test",
      REDIS_URL: "redis://127.0.0.1:56379",
      JWT_SECRET: "unit-test-jwt-secret-0123456789abcdef",
      EDGE_SHARED_SECRET: "unit-test-edge-secret-0123456789abcdef",
      VAULT_MASTER_KEY: Buffer.alloc(32, 7).toString("base64"),
      HERMES_API_URL: "http://127.0.0.1:8080",
      HERMES_EDGE_URL: "http://127.0.0.1:8081",
      HERMES_APP_URL: "http://127.0.0.1:3000",
    };
    const e1 = loadEnv(base);
    expect(e1.DB_POOL_MAX).toBe(25);
    expect(e1.DB_IDLE_TIMEOUT_S).toBe(30);
    expect(e1.DB_MAX_LIFETIME_S).toBe(1800);
    expect(e1.DB_CONNECT_TIMEOUT_S).toBe(10);
    expect(e1.DB_STATEMENT_TIMEOUT_MS).toBe(15_000);

    const e2 = loadEnv({
      ...base,
      DB_POOL_MAX: "50",
      DB_IDLE_TIMEOUT_S: "45",
      DB_MAX_LIFETIME_S: "900",
      DB_CONNECT_TIMEOUT_S: "8",
      DB_STATEMENT_TIMEOUT_MS: "20000",
    });
    expect(e2.DB_POOL_MAX).toBe(50);
    expect(e2.DB_IDLE_TIMEOUT_S).toBe(45);
    expect(e2.DB_MAX_LIFETIME_S).toBe(900);
    expect(e2.DB_CONNECT_TIMEOUT_S).toBe(8);
    expect(e2.DB_STATEMENT_TIMEOUT_MS).toBe(20_000);
  });
});
