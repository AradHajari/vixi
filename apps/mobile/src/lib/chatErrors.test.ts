import { HermesApiError } from "@hermes/client";
import { describe, expect, it } from "vitest";
import { friendly } from "./chatErrors";

describe("friendly", () => {
  it("capacity 429 says in line, not waking up", () => {
    expect(friendly(new HermesApiError(429, "instance_unavailable", "x"))).toMatch(/in line/);
  });
  it("503 still says waking up", () => {
    expect(friendly(new HermesApiError(503, "instance_unavailable", "x"))).toMatch(/waking up/);
  });
});
