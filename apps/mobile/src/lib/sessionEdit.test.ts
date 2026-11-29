import type { Session } from "@hermes/client";
import { describe, expect, it } from "vitest";
import { cleanTitle, filterSessions, sessionEditError, withTitle, withoutSession } from "./sessionEdit";

const mk = (id: string, title: string | null): Session => ({ id, title, started_at: 1, last_active: 1 } as Session);

describe("session edit helpers", () => {
  it("cleans titles", () => {
    expect(cleanTitle("  Trip   to \n Lisbon ")).toBe("Trip to Lisbon");
    expect(cleanTitle("   ")).toBeNull();
    expect(cleanTitle("x".repeat(300))).toHaveLength(120);
  });
  it("renames and removes without touching the others", () => {
    const l = [mk("a", "A"), mk("b", null)];
    expect(withTitle(l, "b", "B").map((s) => s.title)).toEqual(["A", "B"]);
    expect(l[1]!.title).toBeNull();
    expect(withoutSession(l, "a").map((s) => s.id)).toEqual(["b"]);
  });
  it("explains duplicate titles", () => {
    expect(sessionEditError({ status: 409 }, "rename")).toMatch(/already has that name/);
    expect(sessionEditError(new Error("boom"), "delete")).toBe("boom");
    expect(sessionEditError(null, "delete")).toBe("Couldn't delete the chat. Try again.");
  });
});

describe("filterSessions", () => {
  const list = [{ title: "Flight to Lisbon", preview: "cheapest on Friday" }, { title: "E-bikes", preview: "commuter picks" }, { title: null, preview: undefined }];
  it("matches every word in title or preview, ignoring case", () => {
    expect(filterSessions(list, "lisbon friday")).toHaveLength(1);
    expect(filterSessions(list, "BIKES")).toHaveLength(1);
    expect(filterSessions(list, "zzz")).toHaveLength(0);
    expect(filterSessions(list, "  ")).toHaveLength(3);
  });
});
