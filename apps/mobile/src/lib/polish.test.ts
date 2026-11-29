// Chat polish: the approval price line and the Chats tab search merge.
import type { ApprovalCost, Session, SessionSearchHit } from "@hermes/client";
import { afterEach, describe, expect, it } from "vitest";
import { setLocale } from "@/i18n";
import { costLines } from "./approvalCost";
import { mergeSearch, searchable } from "./sessionSearch";

const cost = (over: Partial<ApprovalCost> = {}): ApprovalCost => ({ server: "render", unit: "credits", low: 2, high: 5, note: null, spent: 10, limit: null, over: false, ...over });

describe("approval cost line", () => {
  afterEach(() => setLocale("en"));
  it("shows a range, the chat total and the limit when there is one", () => {
    setLocale("en");
    expect(costLines(cost())).toEqual({ text: "This costs 2–5 credits · chat total 10 credits", warning: null });
    expect(costLines(cost({ low: 3, high: 3, limit: 100 })).text).toBe("This costs 3 credits · chat total 10 of 100 credits");
    expect(costLines(cost({ unit: "USD", low: 0.5, high: 0.5, spent: 1.25 })).text).toBe("This costs 0.5 USD · chat total 1.25 USD");
    expect(costLines(cost({ over: true })).warning).toBe("This goes past the chat's spend limit");
  });
  it("is translated", () => {
    setLocale("de");
    const l = costLines(cost({ limit: 100, over: true }));
    expect(l.text).not.toContain("This costs");
    expect(l.text).toContain("100");
    expect(l.warning).not.toBe("This goes past the chat's spend limit");
  });
});

describe("chat search merge", () => {
  const all: Session[] = [
    { id: "a", title: "Trip to Iceland", preview: "glacier tour" },
    { id: "b", title: "Budget", preview: "rent" },
    { id: "c", title: "Groceries" },
  ];
  const hit = (sessionId: string, snippet: string, title: string | null = null): SessionSearchHit => ({ sessionId, title, snippet, role: "user", lastActive: 1700000000 });

  it("needs two characters", () => {
    expect(searchable(" a ")).toBe(false);
    expect(searchable("ic")).toBe(true);
  });
  it("falls back to the local filter without a server answer", () => {
    expect(mergeSearch(all, "iceland", null).map((s) => s.id)).toEqual(["a"]);
    expect(mergeSearch(all, "iceland", []).map((s) => s.id)).toEqual(["a"]);
  });
  it("puts local matches first, then server hits not shown, with snippets", () => {
    const rows = mergeSearch(all, "iceland", [hit("b", "flights to >>>Iceland<<<"), hit("a", "the >>>Iceland<<< plan"), hit("b", "again"), hit("z", "an >>>Iceland<<< photo", "Photos")]);
    expect(rows.map((s) => s.id)).toEqual(["a", "b", "z"]);
    expect(rows[0]!.snippet).toBe("the >>>Iceland<<< plan");
    expect(rows[1]).toMatchObject({ title: "Budget", preview: "rent", snippet: "flights to >>>Iceland<<<" });
    expect(rows[2]).toEqual({ id: "z", title: "Photos", last_active: 1700000000, snippet: "an >>>Iceland<<< photo" });
  });
});
