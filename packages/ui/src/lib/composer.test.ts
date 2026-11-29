import { describe, expect, it } from "vitest";
import { REVIEW_MODES } from "@hermes/protocol";
import { acceptFiles, canSend, chatModePick, effectiveMode, modePillLabel, pastedName, pillShowsWord, rejectionMessage, truncateMiddle, tutiCopy, modelView, thinkingSwitchApplies } from "./composer";

describe("truncateMiddle", () => {
  it("leaves short names alone", () => {
    expect(truncateMiddle("report.pdf", 20)).toBe("report.pdf");
  });
  it("keeps the extension and the end of the stem", () => {
    const out = truncateMiddle("quarterly-financial-report-2026-final-v2.pdf", 24);
    expect(Array.from(out)).toHaveLength(24);
    expect(out).toMatch(/^quarterly/);
    expect(out).toMatch(/v2\.pdf$/);
    expect(out).toContain("…");
  });
  it("handles names without an extension and tiny budgets", () => {
    expect(truncateMiddle("abcdefghijklmnopqrstuvwxyz", 10)).toHaveLength(10);
    expect(truncateMiddle("abcdef", 1)).toBe("…");
  });
  it("does not split surrogate pairs", () => {
    const out = truncateMiddle("📷📷📷📷📷📷📷📷📷📷📷📷.png", 10);
    expect(Array.from(out)).toHaveLength(10);
    expect(out.endsWith(".png")).toBe(true);
  });
});

describe("acceptFiles", () => {
  const f = (name: string, size = 10) => ({ name, size });
  it("caps the total at 20 and refuses huge files", () => {
    const files = Array.from({ length: 5 }, (_, i) => f(`f${i}`));
    const r = acceptFiles(files, 17);
    expect(r.accepted.map((x) => x.name)).toEqual(["f0", "f1", "f2"]);
    expect(r.rejected).toEqual([{ name: "f3", reason: "limit" }, { name: "f4", reason: "limit" }]);
    const big = acceptFiles([f("huge.mov", 600 * 1024 * 1024), f("ok.txt")], 0);
    expect(big.accepted.map((x) => x.name)).toEqual(["ok.txt"]);
    expect(big.rejected[0]!.reason).toBe("too_big");
  });
  it("says why in one line", () => {
    expect(rejectionMessage([])).toBeNull();
    expect(rejectionMessage([{ name: "a", reason: "limit" }])).toBe("You can attach up to 20 files to one message; 1 file was left out.");
    expect(rejectionMessage([{ name: "big.mov", reason: "too_big" }])).toBe("“big.mov” is larger than 512 MB.");
    expect(rejectionMessage([{ name: "qa-empty.txt", reason: "empty" }])).toBe("“qa-empty.txt” is empty, so there’s nothing to send.");
    expect(rejectionMessage([{ name: "a", reason: "empty" }, { name: "b", reason: "empty" }])).toBe("2 files are empty and were left out.");
  });
  it("refuses empty files before uploading (and they don't count toward the limit)", () => {
    const r = acceptFiles([f("qa-empty.txt", 0), f("ok.txt")], 19);
    expect(r.accepted.map((x) => x.name)).toEqual(["ok.txt"]);
    expect(r.rejected).toEqual([{ name: "qa-empty.txt", reason: "empty" }]);
  });
});

describe("pastedName", () => {
  it("renames clipboard images only", () => {
    const d = new Date(2026, 9, 16, 9, 5, 7);
    expect(pastedName("image.png", "image/png", d)).toBe("Pasted image 2026-10-16 at 09.05.07.png");
    expect(pastedName("image.jpeg", "image/jpeg", d)).toBe("Pasted image 2026-10-16 at 09.05.07.jpg");
    expect(pastedName("holiday.jpg", "image/jpeg", d)).toBe("holiday.jpg");
  });
});

describe("canSend", () => {
  it("needs text or finished uploads, and nothing pending", () => {
    expect(canSend("  ", [])).toBe(false);
    expect(canSend("hi", [])).toBe(true);
    expect(canSend("", [{ status: "done" }])).toBe(true);
    expect(canSend("hi", [{ status: "uploading" }])).toBe(false);
    expect(canSend("hi", [{ status: "error" }])).toBe(false);
  });
});

describe("approval mode helpers", () => {
  it("override wins over the default", () => {
    expect(effectiveMode("smart", null)).toBe("smart");
    expect(effectiveMode("smart", "auto")).toBe("auto");
    expect(effectiveMode("manual", "smart")).toBe("smart");   // Smart can be a chat's own mode
  });
  it("a chat pick is sticky, re-picking the chat's own mode is a no-op, Use default clears", () => {
    expect(chatModePick("manual", null)).toBe("manual");      // equals the default (Ask) but still sticks to the chat
    expect(chatModePick("smart", null)).toBe("smart");
    expect(chatModePick("auto", "auto")).toBeUndefined();     // already this chat's own mode
    expect(chatModePick(null, "smart")).toBeNull();           // Use default
    expect(chatModePick(null, null)).toBeUndefined();
  });
  it("pill labels", () => {
    expect(modePillLabel("manual")).toBe("Ask");
  });
  it("the quiet pill hides only Ask's word; Smart and Auto always show it", () => {
    expect(pillShowsWord("manual", true)).toBe(false);
    expect(pillShowsWord("smart", true)).toBe(true);
    expect(pillShowsWord("auto", true)).toBe(true);
    for (const m of ["manual", "smart", "auto"] as const) expect(pillShowsWord(m, false)).toBe(true);
  });
  it("never shows Hermes", () => {
    for (const r of REVIEW_MODES) expect(tutiCopy(r.description)).not.toMatch(/Hermes/);
    expect(tutiCopy("reading Hermes' protected secrets")).toBe("reading Vixi’s protected secrets");
  });
});

import { attachSuggestions } from "./composer";
describe("attachSuggestions", () => {
  it("gives photo prompts for images and reading prompts for documents", () => {
    expect(attachSuggestions([])).toEqual([]);
    expect(attachSuggestions([{ name: "a.heic", mime: "" }]).map((s) => s.id)).toContain("text");
    const doc = attachSuggestions([{ name: "a.pdf", mime: "application/pdf" }]);
    expect(doc.map((s) => s.id)).toEqual(["summary", "actions", "extract"]);
    expect(doc[0].prompt).toMatch(/document/);
    expect(attachSuggestions([{ name: "a.png", mime: "image/png" }, { name: "b.pdf", mime: "application/pdf" }])[0].id).toBe("summary");
  });
});

describe("modelView", () => {
  const paid = { tiers: [{ id: "smart" as const, available: true }, { id: "fast" as const, available: true }], default: "smart" as const, choice: null, effective: "smart" as const };
  it("follows the chat's pick, else the plan's default", () => {
    expect(modelView(paid, undefined, true)).toMatchObject({ choice: null, effective: "smart" });
    expect(modelView({ ...paid, choice: "fast" }, undefined, true)).toMatchObject({ choice: "fast", effective: "fast" });
  });
  it("uses the local pick before the chat exists", () => {
    expect(modelView(paid, "fast", false)).toMatchObject({ choice: "fast", effective: "fast" });
    expect(modelView(paid, null, false)).toMatchObject({ choice: null, effective: "smart" });
  });
  it("shows nothing when the instance offers no option", () => {
    expect(modelView({ tiers: [{ id: "smart", available: false }, { id: "fast", available: false }], default: null, choice: null, effective: null }, undefined, true)).toBeNull();
  });
});

describe("upload chip while Vixi starts (QA #40)", async () => {
  const { uploadWaitsForVixi } = await import("./composer");
  it("says it waits for Vixi only while the instance is not running and bytes are still pending", () => {
    expect(uploadWaitsForVixi("waking", { status: "uploading", progress: 0.67 })).toBe(true);
    expect(uploadWaitsForVixi("asleep", { status: "uploading" })).toBe(true);
    expect(uploadWaitsForVixi("running", { status: "uploading", progress: 0.67 })).toBe(false);
    expect(uploadWaitsForVixi("waking", { status: "done" })).toBe(false);
    expect(uploadWaitsForVixi(undefined, { status: "uploading", progress: 0.5 })).toBe(false);
  });
});

describe("thinkingSwitchApplies", () => {
  const state = (levels?: Record<string, "low" | "high">) => ({ tiers: [{ id: "smart", available: true }, { id: "fast", available: true }], default: "fast", choice: null, effective: "fast", levels }) as never;
  it("is off when the model in effect fixes its own level (top plan)", () => {
    expect(thinkingSwitchApplies(modelView(state({ smart: "high", fast: "low" }), undefined, true))).toBe(false);
  });
  it("stays on for plans whose models follow the request", () => {
    expect(thinkingSwitchApplies(modelView(state(), undefined, true))).toBe(true);
    expect(thinkingSwitchApplies(null)).toBe(true);
  });
});
