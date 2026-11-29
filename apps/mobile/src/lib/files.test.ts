import { describe, expect, it } from "vitest";
import { LINK_STRINGS, attachProblem, cacheName, canSend, finishing, hideIncompleteLink, isSafeDataImage, linkDate, mediaPathOf, mediaToLinks, mismatchText, pickedName, publicLinkOf, replySource, uploadPct, userContent } from "./files";
import { messagesToTurns, userTurn } from "./turns";

const A = "f_abcdefghijklmnopqrst";
const B = "f_bbbbbbbbbbbbbbbbbbbb";
const block = `<attachments>\n- report.pdf | PDF, 2 pages, 2.3 MB | /opt/data/files/${A}/report.pdf | hermes-file:${A}\n- photo.jpg | image 640×480, 80 KB | /opt/data/files/${B}/photo.jpg | hermes-file:${B}\n</attachments>\n--- report.pdf ---\nQuarterly numbers…`;

describe("userContent (docs/FILES.md §5 user bubble)", () => {
  it("strips the attachments block + digests from the sidecar's parts and ignores image_url parts", () => {
    const r = userContent([{ type: "text", text: "summarize these" }, { type: "text", text: block }, { type: "image_url", image_url: { url: "data:image/jpeg;base64,AAAA" } }]);
    expect(r.text).toBe("summarize these");
    expect(r.files).toEqual([
      { id: A, name: "report.pdf", kind: "pdf", summary: "PDF, 2 pages, 2.3 MB" },
      { id: B, name: "photo.jpg", kind: "image", summary: "image 640×480, 80 KB" },
    ]);
  });
  it("files-only message and plain strings", () => {
    expect(userContent([{ type: "text", text: block }])).toMatchObject({ text: "", files: [{ id: A }, { id: B }] });
    expect(userContent("hello")).toEqual({ text: "hello", files: [] });
    expect(userContent(`hi\n\n${block}`)).toMatchObject({ text: "hi", files: [{ id: A }, { id: B }] });
  });
});

describe("reply preprocessing", () => {
  it("hides a half-written trailing link/image while streaming", () => {
    expect(hideIncompleteLink("Here: [report.pd")).toBe("Here: ");
    expect(hideIncompleteLink(`Here: [report.pdf](hermes-file:${A.slice(0, 8)}`)).toBe("Here: ");
    expect(hideIncompleteLink("![cha")).toBe("");
    expect(hideIncompleteLink(`done [a](hermes-file:${A})`)).toBe(`done [a](hermes-file:${A})`);
  });
  it("MEDIA:/path lines become hermes-media links (not the last line while streaming)", () => {
    const out = mediaToLinks("Plot:\nMEDIA:/opt/data/out/my plot(1).png\nok");
    expect(out).toContain("[my plot(1).png](hermes-media:%2Fopt%2Fdata%2Fout%2Fmy%20plot%281%29.png)");
    expect(mediaPathOf(/\((hermes-media:[^)]+)\)/.exec(out)![1])).toBe("/opt/data/out/my plot(1).png");
    expect(mediaToLinks("MEDIA:/opt/x.png", true)).toBe("MEDIA:/opt/x.png");
    expect(replySource("a\nMEDIA:/opt/x.png\n[b", true)).toContain("hermes-media:");
    expect(mediaPathOf("hermes-media:relative")).toBeNull();
  });
  it("only raster data: images render", () => {
    expect(isSafeDataImage("data:image/png;base64,iVBORw0KGgo=")).toBe(true);
    expect(isSafeDataImage("data:image/svg+xml;base64,PHN2Zz4=")).toBe(false);
    expect(isSafeDataImage("javascript:alert(1)")).toBe(false);
  });
});

describe("composer attachments", () => {
  it("send waits for uploads; files-only allowed; failed ones don't block", () => {
    expect(canSend("", [], false)).toBe(false);
    expect(canSend("hi", [], false)).toBe(true);
    expect(canSend("hi", [], true)).toBe(false);
    expect(canSend("hi", [{ status: "uploading" }], false)).toBe(false);
    expect(canSend("", [{ status: "done" }], false)).toBe(true);
    expect(canSend("", [{ status: "error" }], false)).toBe(false);
    expect(canSend("hi", [{ status: "error" }, { status: "done" }], false)).toBe(false);
  });
  it("progress percent", () => {
    expect(uploadPct({ sent: 50, size: 200, status: "uploading" })).toBe(25);
    expect(uploadPct({ sent: 0, size: 0, status: "uploading" })).toBe(0);
    expect(uploadPct({ sent: 0, size: 0, status: "done" })).toBe(100);
    // 100% only once the server has the file: all bytes sent is "Finishing…" at 99.
    expect(uploadPct({ sent: 199, size: 200, status: "uploading" })).toBe(99);
    expect(uploadPct({ sent: 200, size: 200, status: "uploading" })).toBe(99);
    expect(finishing({ sent: 200, size: 200, status: "uploading" })).toBe(true);
    expect(finishing({ sent: 199, size: 200, status: "uploading" })).toBe(false);
    expect(finishing({ sent: 200, size: 200, status: "done" })).toBe(false);
    expect(finishing({ sent: 0, size: 0, status: "uploading" })).toBe(false);
  });
  it("content warnings in words", () => {
    expect(mismatchText({ ext: "pdf", expected: "pdf", actual: "text" })).toEqual({
      short: "Doesn’t look like a PDF",
      text: "This file is named .pdf but contains plain text. Vixi may not be able to read it as a PDF.",
    });
    expect(mismatchText({ ext: "jpg", expected: "image", actual: "media" }).text).toContain("video, audio or HEIC photo");
  });
  it("names picked assets (camera shots have none) and keeps cache names path-safe", () => {
    const now = new Date(2026, 9, 17, 9, 5, 3).getTime();
    expect(pickedName({ fileName: "IMG_0001.HEIC", uri: "file:///x/abc.heic" })).toBe("IMG_0001.HEIC");
    expect(pickedName({ uri: "file:///cache/ImagePicker/5E2C1D9A-1111-2222-3333-444455556666.jpg", mimeType: "image/jpeg" }, now)).toBe("photo-20261017-090503.jpg");
    expect(pickedName({ uri: "file:///cache/ImagePicker/clip.mov", mimeType: "video/quicktime" }, now)).toBe("clip.mov");
    expect(pickedName({ uri: "file:///cache/x", mimeType: "video/mp4" }, now)).toBe("video-20261017-090503.mp4");
    expect(cacheName("../a/b:c.pdf")).toBe("_a_b_c.pdf");
    expect(cacheName("")).toBe("file");
  });
});

describe("attachProblem", () => {
  it("explains what cannot be attached", () => {
    expect(attachProblem({ name: "notes.pdf", size: 10 })).toBeNull();
    expect(attachProblem({ name: "Setup.EXE", size: 10 })).toMatch(/installers/);
    expect(attachProblem({ name: "a.txt", size: 0 })).toMatch(/empty/);
    expect(attachProblem({ name: "big.mov", size: 600 * 1024 * 1024 })).toMatch(/up to 512/);
  });
});

describe("public links", () => {
  it("reads the link a share_file result carries, nothing else", () => {
    const link = { id: "l1", url: "https://tavix.dev/s/" + "A".repeat(43), expiresAt: "2026-11-05T12:00:00.000Z" };
    expect(publicLinkOf({ ok: true, link: { ...link, opens: 0 } })).toEqual(link);
    expect(publicLinkOf({ ok: true, id: "f_" + "a".repeat(20), link })).toEqual({ ...link, fileId: "f_" + "a".repeat(20) });
    expect(publicLinkOf({ ok: true, id: "not-a-file", link })).toEqual(link);
    expect(publicLinkOf({ ok: true })).toBeNull();
    expect(publicLinkOf({ link: { ...link, url: "javascript:alert(1)" } })).toBeNull();
    expect(publicLinkOf(null)).toBeNull();
    expect(linkDate("2026-11-05T12:00:00.000Z", "en-US")).toBe("Nov 5, 2026");
    expect(LINK_STRINGS.copied("Nov 5, 2026")).toBe("Link copied · expires Nov 5, 2026");
  });
});
