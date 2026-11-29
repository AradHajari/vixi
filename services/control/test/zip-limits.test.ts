// TST-sw1-w-002: the upload limit counts compressed bytes; a tiny DOCX/XLSX must not inflate to hundreds of MiB.
import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { docxToText, xlsxToText } from "../src/services/knowledge/extract";
import { readPkg } from "../src/services/workflows/ooxml";

const bomb = (name: string) => zipSync({ [name]: [new Uint8Array(60 * 1024 * 1024), { level: 9 }] });

describe("zip bombs", () => {
  it("a ~60 KB DOCX declaring 60 MiB of XML is refused before inflating", () => {
    const z = bomb("word/document.xml");
    expect(z.length).toBeLessThan(200_000);
    expect(() => docxToText(z)).toThrow(/too large once unpacked/);
  });
  it("same for XLSX and the questionnaire package reader", () => {
    expect(() => xlsxToText(bomb("xl/worksheets/sheet1.xml"))).toThrow(/too large once unpacked/);
    expect(() => readPkg(bomb("word/document.xml"))).toThrow(/too large once unpacked/);
  });
  it("ordinary documents still open", () => {
    const docx = zipSync({ "word/document.xml": strToU8('<w:document><w:p><w:r><w:t>Hello</w:t></w:r></w:p></w:document>') });
    expect(docxToText(docx)).toContain("Hello");
  });
});
