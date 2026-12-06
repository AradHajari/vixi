import { describe, expect, it } from "vitest";
import type { ClassInvite } from "@hermes/protocol";
import { afterAnswer, inviteNotice } from "./invites-logic";
import { newestFirst, notionHookView } from "../work-app/notion-webhook-logic";

const inv = (classId: string): ClassInvite => ({ classId, name: `Class ${classId}`, role: "student", subject: null, teacher: "Ms Rivera", invitedAt: "2026-12-02T10:00:00Z" });

describe("class invites", () => {
  it("names one class, counts several, hides when none", () => {
    expect(inviteNotice([])).toBeNull();
    expect(inviteNotice([inv("a")])).toBe("one");
    expect(inviteNotice([inv("a"), inv("b")])).toBe("many");
  });
  it("answering one moves the sheet to the next, then closes it", () => {
    const a = afterAnswer([inv("a"), inv("b")], "a");
    expect(a.rest.map((i) => i.classId)).toEqual(["b"]);
    expect(a.next?.classId).toBe("b");
    expect(afterAnswer(a.rest, "b")).toEqual({ rest: [], next: null });
  });
});

describe("Notion live updates", () => {
  const base = { url: "https://api.test/v1/hooks/knowledge/notion/s1", verifiedAt: null };
  it("is on once verified, pending while a token waits, else off", () => {
    expect(notionHookView({ ...base, verified: true, verifiedAt: "2026-12-02T10:00:00Z", pending: [] })).toBe("on");
    expect(notionHookView({ ...base, verified: false, pending: [{ token: "secret_x", at: "2026-12-02T10:00:00Z" }] })).toBe("pending");
    expect(notionHookView({ ...base, verified: false, pending: [] })).toBe("off");
  });
  it("lists the newest token first", () => {
    const s = { ...base, verified: false, pending: [{ token: "old", at: "2026-12-02T09:00:00Z" }, { token: "new", at: "2026-12-02T10:00:00Z" }] };
    expect(newestFirst(s).map((p) => p.token)).toEqual(["new", "old"]);
  });
});
