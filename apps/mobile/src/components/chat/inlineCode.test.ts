import { describe, expect, it } from "vitest";
import { keepCodeTogether } from "./inlineCode";

const WJ = "\u2060";
describe("keepCodeTogether (S3)", () => {
  it("glues a short path and file name so they never split at / - or .", () => {
    expect(keepCodeTogether("/private/tmp/r2n-ws")).toBe(`/${WJ}private/${WJ}tmp/${WJ}r2n-${WJ}ws`);
    expect(keepCodeTogether("r2-timer.txt")).toBe(`r2-${WJ}timer.${WJ}txt`);
    expect(keepCodeTogether("~/Downloads")).toBe(`~/${WJ}Downloads`);
  });
  it("leaves plain words, spaces and a trailing mark alone", () => {
    expect(keepCodeTogether("made")).toBe("made");
    expect(keepCodeTogether("ls -la")).toBe(`ls -${WJ}la`);
    expect(keepCodeTogether("a.")).toBe("a.");
  });
  it("keeps the break points of a long span (longer than a line)", () => {
    const long = "/Users/alex/dev/my-app/worktrees/p1-chat-ui/apps/mobile";
    expect(keepCodeTogether(long)).toBe(long);
  });
  it("reads the same once the joiners are removed", () => {
    for (const c of ["/private/tmp/r2n-ws", "df -h / && du", "a=b+c|d"]) expect(keepCodeTogether(c).replaceAll(WJ, "")).toBe(c);
  });
});
