import { describe, expect, it } from "vitest";
import { askPathFor, askTextFromUrl, cleanAsk, MAX_ASK } from "./ask";
import { runShortcutCallbackUrl, runShortcutUrl } from "./shortcuts";

describe("ask deep link", () => {
  it("reads text from tavix:// and hermes:// links", () => {
    expect(askTextFromUrl("tavix://ask?text=What%27s%20next%3F")).toBe("What's next?");
    expect(askTextFromUrl("hermes://ask?q=hello+there")).toBe("hello there");
    expect(askTextFromUrl("tavix:///ask?text=hi")).toBe("hi");
    expect(askTextFromUrl("TAVIX://ask/?text=hi#x")).toBe("hi");
  });
  it("ignores other links and empty questions", () => {
    expect(askTextFromUrl("tavix://work/ask?text=hi")).toBeNull();
    expect(askTextFromUrl("https://evil.example/ask?text=hi")).toBeNull();
    expect(askTextFromUrl("tavix://ask")).toBeNull();
    expect(askTextFromUrl("tavix://ask?text=%20%20")).toBeNull();
    expect(askTextFromUrl("tavix://asked?text=hi")).toBeNull();
  });
  it("routes to Home with the text encoded", () => {
    expect(askPathFor("tavix://ask?text=a%26b%3Dc")).toBe("/?ask=a%26b%3Dc");
    expect(askPathFor("tavix://settings")).toBeNull();
  });
  it("cleans and caps", () => {
    expect(cleanAsk("  hi \u0000 ")).toBe("hi");
    expect(cleanAsk(null)).toBeNull();
    expect(cleanAsk(5)).toBeNull();
    expect(cleanAsk("x".repeat(MAX_ASK + 50))?.length).toBe(MAX_ASK);
  });
});

describe("shortcuts bridge", () => {
  it("builds run-shortcut urls with %20 spaces", () => {
    expect(runShortcutUrl("Send Note")).toBe("shortcuts://run-shortcut?name=Send%20Note");
    expect(runShortcutUrl("Do It", "a b&c")).toBe("shortcuts://run-shortcut?name=Do%20It&input=text&text=a%20b%26c");
  });
  it("rejects empty or huge names", () => {
    expect(runShortcutUrl("  ")).toBeNull();
    expect(runShortcutUrl("x".repeat(201))).toBeNull();
  });
  it("adds x-callback return", () => {
    const u = runShortcutCallbackUrl("Go", undefined)!;
    expect(u.startsWith("shortcuts://x-callback-url/run-shortcut?name=Go&x-success=tavix%3A%2F%2F")).toBe(true);
  });
});
