// TST-api-p2-214: .env.example's placeholder secrets are long enough to pass the length checks; startup must still refuse them.
import { describe, expect, it } from "vitest";
import { loadEnv } from "../src/env";
import { TEST_SECRETS } from "./helpers";

const base = { DATABASE_URL: "postgres://u:real-pass@db/x", REDIS_URL: "redis://r", ...TEST_SECRETS };

describe("placeholder secrets", () => {
  it("real-looking secrets load", () => {
    expect(() => loadEnv(base)).not.toThrow();
  });
  it("the .env.example values are refused, by name", () => {
    expect(() => loadEnv({ ...base, JWT_SECRET: "CHANGE_ME_at_least_32_characters_long_xxxxxxxx" })).toThrow(/JWT_SECRET.*placeholders/);
    expect(() => loadEnv({ ...base, EDGE_SHARED_SECRET: "CHANGE_ME_16_plus_chars" })).toThrow(/EDGE_SHARED_SECRET/);
    expect(() => loadEnv({ ...base, DATABASE_URL: "postgres://hermes:CHANGE_ME@postgres:5432/hermes" })).toThrow(/DATABASE_URL/);
    expect(() => loadEnv({ ...base, JWT_SECRET: "a".repeat(40) })).toThrow(/JWT_SECRET/);
  });
});
