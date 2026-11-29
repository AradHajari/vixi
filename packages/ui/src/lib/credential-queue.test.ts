import { describe, expect, it } from "vitest";
import type { CredentialRequest } from "@hermes/protocol";
import { mergeCredentialQueue } from "./credential-queue";

const r = (id: string, status: CredentialRequest["status"] = "pending"): CredentialRequest =>
  ({ id, service: "duffel", fields: [], reason: "", scope: "connection:duffel", origin: null, status, createdAt: "2026-10-30T00:00:00Z" });

describe("mergeCredentialQueue", () => {
  it("queues new pending requests once and skips handled ones", () => {
    const q = mergeCredentialQueue([], [r("a"), r("b")], new Set(["b"]));
    expect(q.map((x) => x.id)).toEqual(["a"]);
    expect(mergeCredentialQueue(q, [r("a")], new Set())).toBe(q);
  });
  it("a request resolved elsewhere closes its open sheet", () => {
    const q = mergeCredentialQueue([r("a"), r("b")], [r("a", "declined")], new Set());
    expect(q.map((x) => x.id)).toEqual(["b"]);
    expect(mergeCredentialQueue(q, [r("a", "fulfilled")], new Set())).toBe(q);
  });
});
