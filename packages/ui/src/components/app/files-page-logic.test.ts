import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { FileInfo } from "@hermes/client";
import { applyFirstPage, filterFiles, groupByDate, kindsOf, matchesQuery, mergeFiles, locatePreview, previewBody, previewKey, prettyJson, tooBig, RETRY_AFTER_MS, serverFilter, shouldLoad, undoReinsert, quickFilter, sortFiles } from "./files-page-logic";

// Shared with python/hermes_cloud/tests/test_files.py (MATCH_VECTORS): keep both in step.
const MATCH_VECTORS: Array<[string, string, string, boolean]> = [
  ["qa-memo.pdf", "pdf", "memo", true],
  ["qa-memo.pdf", "pdf", "MEMO pdf", true],
  ["Résumé.docx", "document", "resume", true],
  ["resume.docx", "document", "RÉSUMÉ", true],
  ["Straße.txt", "text", "strasse", true],
  ["b.png", "image", "photo", true],
  ["deck.pptx", "presentation", "slides", true],
  ["b.png", "image", "memo", false],
  ["qa-memo.pdf", "pdf", "memo budget", false],
  ["تقرير.pdf", "pdf", "تقرير", true],
  ["anything.bin", "other", "   ", true],
];

const f = (id: string, name: string, createdAt: string, extra: Partial<FileInfo> = {}): FileInfo => ({
  id, name, createdAt, mime: "", size: 10, kind: "other", direction: "in", path: `/opt/data/files/${id}/${name}`, hasThumb: false, ...extra,
});

describe("matchesQuery", () => {
  it("matches the shared vectors", () => {
    for (const [name, kind, q, want] of MATCH_VECTORS) expect([name, q, matchesQuery(name, kind, q)]).toEqual([name, q, want]);
  });
  it("caps very long queries at 200 chars", () => {
    expect(matchesQuery("a.txt", "text", `${"a ".repeat(100)}zzz`)).toBe(true); // "zzz" is past the cap
  });
});

describe("filters", () => {
  const files = [
    f("f_a", "a.png", "2026-10-29T10:00:00Z", { kind: "image", direction: "in" }),
    f("f_b", "b.pdf", "2026-10-29T09:00:00Z", { kind: "pdf", direction: "out" }),
    f("f_c", "song.mp3", "2026-10-28T09:00:00Z", { kind: "audio", direction: "in" }),
    f("f_d", "x.zip", "2026-10-27T09:00:00Z", { kind: "archive", direction: "out" }),
  ];
  it("direction, type and query", () => {
    expect(filterFiles(files, { dir: "out" }).map((x) => x.id)).toEqual(["f_b", "f_d"]);
    expect(filterFiles(files, { type: "media" }).map((x) => x.id)).toEqual(["f_c"]);
    expect(filterFiles(files, { type: "other" }).map((x) => x.id)).toEqual(["f_d"]);
    expect(filterFiles(files, { q: "pdf" }).map((x) => x.id)).toEqual(["f_b"]);
    expect(kindsOf("all")).toBeUndefined();
    expect(kindsOf("pdf")).toEqual(["pdf"]);
  });
});

describe("server views", () => {
  it("send every active filter to the instance, one view per filter", () => {
    expect(serverFilter("all", "all", "  ")).toEqual({ key: '["","",""]' });
    const v = serverFilter("out", "media", " Memo ");
    expect(v).toMatchObject({ direction: "out", kinds: ["audio", "video"], q: "Memo" });
    expect(v.key).not.toBe(serverFilter("in", "media", "memo").key);
    expect(serverFilter("out", "media", "MEMO").key).toBe(v.key); // same terms, same view (and cursor)
  });
  it("a first page replaces only its own window of its own view", () => {
    const have = [
      f("f_new", "gone.pdf", "2026-10-29T10:00:00Z", { kind: "pdf", direction: "out" }), // deleted on another device
      f("f_in", "mine.pdf", "2026-10-29T09:30:00Z", { kind: "pdf", direction: "in" }), // other view: kept
      f("f_old", "old.pdf", "2026-10-01T09:00:00Z", { kind: "pdf", direction: "out" }), // older than the page: kept
    ];
    const page = { files: [f("f_p", "p.pdf", "2026-10-29T09:00:00Z", { kind: "pdf", direction: "out" })], more: true };
    const out = applyFirstPage(have, page, (x) => x.direction === "out");
    expect(out.map((x) => x.id)).toEqual(["f_in", "f_p", "f_old"]);
    expect(applyFirstPage(have, { files: page.files, more: false }, (x) => x.direction === "out").map((x) => x.id)).toEqual(["f_in", "f_p"]);
  });
});

describe("groupByDate", () => {
  it("Today / Yesterday / Previous 7 days / months, in the viewer's time zone", () => {
    const tz = "America/Toronto"; // UTC-4 in October
    const now = new Date("2026-10-29T15:00:00Z"); // 11:00 in Toronto
    const files = [
      f("f_1", "a", "2026-10-29T05:00:00Z"), // 01:00 local: today
      f("f_2", "b", "2026-10-29T02:00:00Z"), // 22:00 local on the 28th: yesterday (UTC says today)
      f("f_3", "c", "2026-10-25T12:00:00Z"), // 4 days ago
      f("f_4", "d", "2026-10-02T12:00:00Z"),
      f("f_5", "e", "2026-09-30T12:00:00Z"),
    ];
    const s = groupByDate(files, { now, locale: "en-US", timeZone: tz });
    expect(s.map((x) => [x.kind, x.label ?? "", x.items.map((i) => i.id)])).toEqual([
      ["today", "", ["f_1"]], ["yesterday", "", ["f_2"]], ["week", "", ["f_3"]],
      ["month", "October 2026", ["f_4"]], ["month", "September 2026", ["f_5"]],
    ]);
  });
});

describe("previewBody", () => {
  it("routes each kind to a body", () => {
    expect(previewBody("spreadsheet", "qa-table.csv", 100)).toBe("text");
    expect(previewBody("spreadsheet", "planets_distances.xlsx", 100)).toBe("pdf");
    expect(previewBody("document", "planets_document.docx", 100)).toBe("pdf");
    expect(previewBody("presentation", "planets_slides.pptx", 100)).toBe("pdf");
    expect(previewBody("pdf", "big.pdf", 101 * 1024 * 1024)).toBe("fallback");
    expect(previewBody("archive", "bundle.zip", 10)).toBe("archive");
    expect(previewBody("archive", "bundle.7z", 10)).toBe("fallback");
    expect(previewBody("document", "book.epub", 10)).toBe("epub");
    expect(previewBody("text", "notes.md", 10)).toBe("markdown");
    expect(previewBody("code", "main.py", 10)).toBe("text");
    expect(previewBody("image", "qa-photo.png", 10)).toBe("image");
    expect(previewBody("video", "clip.mp4", 10)).toBe("video");
    expect(previewBody("audio", "song.mp3", 10)).toBe("audio");
    expect(previewBody("font", "x.woff2", 10)).toBe("fallback");
  });
});

describe("undoReinsert", () => {
  it("puts a restored file back at its sorted place, once", () => {
    const list = [f("f_3", "c", "2026-10-29T12:00:00Z"), f("f_1", "a", "2026-10-29T10:00:00Z")];
    const back = f("f_2", "b", "2026-10-29T11:00:00Z");
    expect(undoReinsert(list, back).map((x) => x.id)).toEqual(["f_3", "f_2", "f_1"]);
    expect(undoReinsert(undoReinsert(list, back), back).map((x) => x.id)).toEqual(["f_3", "f_2", "f_1"]);
    // Same second: id breaks the tie (descending), like the instance.
    const same = [f("f_b", "b", "2026-10-29T10:00:00Z"), f("f_a", "a", "2026-10-29T10:00:00Z")];
    expect(undoReinsert(same, f("f_c", "c", "2026-10-29T10:00:00Z")).map((x) => x.id)).toEqual(["f_c", "f_b", "f_a"]);
    expect(mergeFiles(same, [same[0]!]).length).toBe(2);
  });
});

describe("locatePreview (the open file is tracked by identity, not position)", () => {
  const it_ = (id: string) => ({ id, name: id });
  it("follows the file when the list gains one at the top", () => {
    const key = previewKey(it_("f_2"));
    expect(locatePreview([it_("f_3"), it_("f_2"), it_("f_1")], key, 0)).toBe(1);
  });
  it("is -1 once the file is gone, so the overlay closes", () => {
    expect(locatePreview([it_("f_3"), it_("f_1")], previewKey(it_("f_2")), 1)).toBe(-1);
    expect(locatePreview([], "f_2", 0)).toBe(-1);
  });
  it("keeps the hint when the key still sits there, and takes the nearest of two equal images", () => {
    const a = { src: "blob:a", name: "a" };
    const list = [a, { src: "blob:b", name: "b" }, a];
    expect(locatePreview(list, "blob:a", 2)).toBe(2);
    expect(locatePreview(list, "blob:a", 1)).toBe(0);
  });
  it("keys by id, then src, then name", () => {
    expect(previewKey({ id: "x", src: "s", name: "n" })).toBe("x");
    expect(previewKey({ src: "s", name: "n" })).toBe("s");
    expect(previewKey({ name: "n" })).toBe("n");
  });
});

describe("shouldLoad (a failing file is not requested in a loop)", () => {
  const failed = (over = {}) => ({ error: "boom", promise: null, final: false, retryAt: 1000 + RETRY_AFTER_MS, ...over });
  it("loads a new entry, not one in flight, and waits out the back-off after a failure", () => {
    expect(shouldLoad(undefined, 0)).toBe(true);
    expect(shouldLoad({ error: null, promise: {}, final: false, retryAt: 0 }, 0)).toBe(false);
    expect(shouldLoad(failed(), 1000)).toBe(false);
    expect(shouldLoad(failed(), 1000 + RETRY_AFTER_MS - 1)).toBe(false);
    expect(shouldLoad(failed(), 1000 + RETRY_AFTER_MS)).toBe(true);
  });
  it("never retries a settled miss (no thumbnail)", () => {
    expect(shouldLoad(failed({ final: true, retryAt: 0 }), 1e12)).toBe(false);
  });
});

describe("file kind labels are translated in every locale", () => {
  const dir = join(__dirname, "../../../../../apps/app-assets/messages/app");
  const kinds = ["image", "pdf", "document", "spreadsheet", "presentation", "audio", "video", "archive", "model3d", "text", "code", "data", "font", "other"];
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".json"))) {
    it(f, () => {
      const files = (JSON.parse(readFileSync(join(dir, f), "utf8")) as { app: { files: { kind: Record<string, string>; preview: Record<string, string> } } }).app.files;
      for (const k of kinds) expect(files.kind[k], k).toBeTruthy();
      expect(files.preview.deleted).toBeTruthy();
    });
  }
});

describe("Files page chips and sort", () => {
  it("maps each chip to a direction or a group of kinds", () => {
    expect(quickFilter("all")).toEqual({ dir: "all", type: "all" });
    expect(quickFilter("vixi")).toEqual({ dir: "out", type: "all" });
    expect(quickFilter("uploaded")).toEqual({ dir: "in", type: "all" });
    expect(kindsOf(quickFilter("images").type)).toEqual(["image"]);
    expect(kindsOf(quickFilter("documents").type)).toEqual(["pdf", "document", "spreadsheet", "presentation", "text"]);
  });
  it("sorts by date, natural name and size without changing the input", () => {
    const list = [f("c", "file 10.txt", "2026-03-03T00:00:00Z", { size: 5 }), f("b", "File 2.txt", "2026-03-02T00:00:00Z", { size: 50 }), f("a", "apple.txt", "2026-03-01T00:00:00Z", { size: 20 })];
    const ids = (s: Parameters<typeof sortFiles>[1]) => sortFiles(list, s, "en").map((x) => x.id).join("");
    expect([ids("newest"), ids("oldest"), ids("name"), ids("size")]).toEqual(["cba", "abc", "abc", "bac"]);
    expect(list.map((x) => x.id).join("")).toBe("cba");
  });
});

describe("more previews", () => {
  it("routes html, zip, json", () => {
    expect(previewBody("code", "page.html", 100)).toBe("html");
    expect(previewBody("code", "page.html", 5 * 1024 * 1024)).toBe("fallback");
    expect(previewBody("archive", "bundle.zip", 1e9)).toBe("archive");
    expect(previewBody("data", "x.json", 10)).toBe("text");
  });
  it("tooBig tells a huge file from an unsupported one", () => {
    expect(tooBig("pdf", "a.pdf", 200 * 1024 * 1024)).toBe(true);
    expect(tooBig("pdf", "a.pdf", 1000)).toBe(false);
    expect(tooBig("other", "a.bin", 1e12)).toBe(false);
  });
  it("prettyJson formats valid json only", () => {
    expect(prettyJson('{"a":[1,2]}')).toBe('{\n  "a": [\n    1,\n    2\n  ]\n}');
    expect(prettyJson("not json")).toBe("not json");
  });
});
