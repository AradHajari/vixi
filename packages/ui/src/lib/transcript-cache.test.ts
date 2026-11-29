import { describe, expect, it } from "vitest";
import { afterHistoryRead, cachedTranscript, forgetTranscript, rememberTranscript, transcriptKey } from "./transcript-cache";

describe("transcript cache while Vixi wakes (QA #16)", () => {
  it("keeps the prior rows when the instance read fails, then the live read replaces them", () => {
    const key = transcriptKey("u1", "s1");
    forgetTranscript(key);
    expect(afterHistoryRead(key, { ok: true, rows: ["hello", "hi there"] })).toEqual({ rows: ["hello", "hi there"], from: "live" });
    expect(afterHistoryRead(key, { ok: false })).toEqual({ rows: ["hello", "hi there"], from: "cache" });
    expect(afterHistoryRead(key, { ok: true, rows: ["hello", "hi there", "new"] })!.from).toBe("live");
    expect(cachedTranscript(key)).toEqual(["hello", "hi there", "new"]);
  });
  it("nothing remembered: the failure stands; rows are never shared between users", () => {
    rememberTranscript(transcriptKey("u1", "s2"), ["mine"]);
    expect(afterHistoryRead(transcriptKey("u2", "s2"), { ok: false })).toBeNull();
  });
});
