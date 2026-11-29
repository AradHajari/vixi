import { describe, expect, it } from "vitest";
import { createTranslator } from "@vixi/ui/lib/i18n/format";
import en from "../../app-assets/messages/app/en.json";
import ja from "../../app-assets/messages/app/ja.json";
import { clip, detailLines, detailsConsistent, type PendingApproval } from "./approval";

const a: PendingApproval = { id: 1, summary: "type “hello” into Notes", kind: "type", ts: 1, timeout_s: 60, app: "Notes", bundle_id: "com.apple.Notes", role: "AXTextArea", text_length: 5, text_preview: "hello" };

describe("approval sheet details", () => {
  it("shows app, element and text length", () => {
    const t = createTranslator("en", en, "app.desktop.approval");
    expect(detailLines(a, t)).toEqual([["App", "Notes (com.apple.Notes)"], ["Element", "AXTextArea"], ["Text", "5 characters: “hello”"]]);
    expect(detailLines({ ...a, text_length: 1, text_preview: "h" }, t).at(-1)).toEqual(["Text", "1 character: “h”"]);
  });
  it("labels the details in the app language", () => {
    const t = createTranslator("ja", ja, "app.desktop.approval");
    expect(detailLines(a, t).map(([k]) => k)).toEqual(["アプリ", "要素", "テキスト"]);
    expect(detailLines(a, t).at(-1)?.[1]).toBe("5文字: “hello”");
  });
  it("blocks Allow when the structured details disagree with the request text", () => {
    expect(detailsConsistent(a)).toBe(true);
    expect(detailsConsistent({ ...a, text_preview: "rm -rf" })).toBe(false);
    expect(detailsConsistent({ ...a, text_length: 2 })).toBe(false);
  });
  it("clips long text", () => { expect(clip("abcdef", 4)).toBe("abc…"); });
});
