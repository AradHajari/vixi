import { describe, expect, it } from "vitest";
import { FIRST_CHUNK, MIN_RANGE, openPdfSource, totalFromContentRange, type FetchRange } from "./pdf-source";

const ctl = new AbortController().signal;
const file = (n: number) => new Uint8Array(n).map((_, i) => i % 251);

/** A server honouring Range (or not), logging each request. */
function server(data: Uint8Array, opts: { range?: boolean; hideTotal?: boolean } = {}) {
  const log: Array<[number | null, number | null]> = [];
  const fetchRange: FetchRange = async (b, e) => {
    log.push([b, e]);
    if (opts.range === false || b == null) return { status: 200, contentRange: null, bytes: data };
    const end = Math.min(e ?? data.length, data.length);
    return { status: 206, contentRange: opts.hideTotal ? null : `bytes ${b}-${end - 1}/${data.length}`, bytes: data.subarray(b, end) };
  };
  return { fetchRange, log };
}

describe("openPdfSource", () => {
  it("parses the total out of Content-Range", () => {
    expect(totalFromContentRange("bytes 0-262143/9182226")).toBe(9182226);
    expect(totalFromContentRange("bytes 0-9/*")).toBeNull();
    expect(totalFromContentRange(null)).toBeNull();
  });

  it("a big PDF costs one 256 KiB request up front, then only what PDF.js asks for", async () => {
    const data = file(9_000_000);
    const s = server(data);
    const src = await openPdfSource(s.fetchRange, ctl);
    expect(src.kind).toBe("ranged");
    expect(src.length).toBe(9_000_000);
    expect(s.log).toEqual([[0, FIRST_CHUNK]]);
    if (src.kind !== "ranged") throw new Error();
    expect(src.initial.length).toBe(FIRST_CHUNK);
    // PDF.js asks for 64 KiB at the end (xref): widened to MIN_RANGE, clamped to the file, never a full download.
    const tail = await src.read(8_990_000, 9_000_000 - 1000, ctl);
    expect(tail.length).toBe(9_000_000 - 8_990_000);
    const mid = await src.read(1_000_000, 1_000_000 + 65_536, ctl);
    expect(mid.length).toBe(MIN_RANGE);
    expect(s.log.every(([b]) => b !== null)).toBe(true);
  });

  it("a small file is one request and handed over whole", async () => {
    const s = server(file(100_000));
    const src = await openPdfSource(s.fetchRange, ctl);
    expect(src.kind).toBe("whole");
    expect(s.log.length).toBe(1);
  });

  it("a server that ignores Range still works (200 = the whole body)", async () => {
    const s = server(file(2_000_000), { range: false });
    const src = await openPdfSource(s.fetchRange, ctl);
    expect(src.kind).toBe("whole");
    expect(src.length).toBe(2_000_000);
  });

  it("an unreadable Content-Range falls back to the size the caller knows, else downloads once", async () => {
    const data = file(3_000_000);
    const known = server(data, { hideTotal: true });
    expect((await openPdfSource(known.fetchRange, ctl, 3_000_000)).kind).toBe("ranged");
    const unknown = server(data, { hideTotal: true });
    const src = await openPdfSource(unknown.fetchRange, ctl);
    expect(src.kind).toBe("whole");
    expect(unknown.log).toEqual([[0, FIRST_CHUNK], [null, null]]);
  });

  it("a range answered with the whole body is sliced", async () => {
    const data = file(1_000_000);
    let n = 0;
    const fetchRange: FetchRange = async (b) => (n++ === 0
      ? { status: 206, contentRange: `bytes 0-${FIRST_CHUNK - 1}/1000000`, bytes: data.subarray(0, FIRST_CHUNK) }
      : { status: 200, contentRange: null, bytes: b == null ? data : data });
    const src = await openPdfSource(fetchRange, ctl);
    if (src.kind !== "ranged") throw new Error("expected ranged");
    const piece = await src.read(500_000, 500_100, ctl);
    expect(piece.length).toBe(MIN_RANGE);
    expect(piece[0]).toBe(data[500_000]);
  });
});
