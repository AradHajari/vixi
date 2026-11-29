import { describe, expect, it } from "vitest";
import { HermesApiError } from "@hermes/client";
import { alreadyEnded, backgroundOf, elapsed, finishedKey } from "./background-chip";

describe("background chip", () => {
  it("keeps this chat's processes, newest first", () => {
    const list = [
      { id: "a", sessionId: "s1", command: "npm test", startedAt: "2026-11-08T10:00:00Z" },
      { id: "b", sessionId: "s2", command: "make", startedAt: "2026-11-08T10:01:00Z" },
      { id: "c", sessionId: "s1", command: "npm run build", startedAt: "2026-11-08T10:02:00Z" },
    ];
    expect(backgroundOf(list, "s1").map((p) => p.id)).toEqual(["c", "a"]);
    expect(backgroundOf(list, null)).toEqual([]);
  });
  it("formats elapsed time", () => {
    const t0 = Date.parse("2026-11-08T10:00:00Z");
    expect(elapsed("2026-11-08T10:00:00Z", t0 + 42_000)).toBe("0:42");
    expect(elapsed("2026-11-08T10:00:00Z", t0 + 725_000)).toBe("12:05");
    expect(elapsed("2026-11-08T10:00:00Z", t0 + 3_729_000)).toBe("1:02:09");
    expect(elapsed(null, t0)).toBe("");
  });
  it("says who stopped a finished process", () => {
    expect(finishedKey({ stoppedBy: "user", exitCode: null })).toBe("stoppedByYou");
    expect(finishedKey({ stoppedBy: "vixi", exitCode: -15 })).toBe("stoppedByVixi");
    expect(finishedKey({ stoppedBy: null, exitCode: 0 })).toBe("ok");
    expect(finishedKey({ stoppedBy: null, exitCode: 2 })).toBe("failed");
    expect(finishedKey({ stoppedBy: null, exitCode: null })).toBe("stopped");
  });
  it("treats a Stop on a process that already ended (404) as done, not as a failure", () => {
    expect(alreadyEnded(new HermesApiError(404, "not_found", "gone"))).toBe(true);
    expect(alreadyEnded(new HermesApiError(500, "boom", "x"))).toBe(false);
    expect(alreadyEnded(new Error("offline"))).toBe(false);
  });
});
