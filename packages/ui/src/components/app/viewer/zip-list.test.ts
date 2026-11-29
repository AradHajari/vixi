import { describe, expect, it } from "vitest";
import { listZip } from "./zip-list";

function zip(names: string[]): Uint8Array {
  const enc = new TextEncoder();
  const parts: number[][] = [];
  let dirLen = 0;
  for (const n of names) {
    const nb = [...enc.encode(n)];
    const h = new Array(46).fill(0);
    h[0] = 0x50; h[1] = 0x4b; h[2] = 1; h[3] = 2;
    h[20] = 5; h[24] = 10; // packed 5, size 10
    h[28] = nb.length;
    parts.push([...h, ...nb]); dirLen += 46 + nb.length;
  }
  const e = new Array(22).fill(0);
  e[0] = 0x50; e[1] = 0x4b; e[2] = 5; e[3] = 6; e[10] = names.length; e[12] = dirLen & 255; e[13] = dirLen >> 8;
  return new Uint8Array([...new Array(40).fill(7), ...parts.flat(), ...e]);
}

describe("listZip", () => {
  it("reads names, sizes and folders from the tail", () => {
    const r = listZip(zip(["a.txt", "dir/", "dir/b.csv"]))!;
    expect(r.entries.map((x) => x.name)).toEqual(["a.txt", "dir/", "dir/b.csv"]);
    expect(r.entries[1]!.dir).toBe(true);
    expect(r.entries[0]).toMatchObject({ size: 10, packed: 5 });
    expect(r.truncated).toBe(false);
  });
  it("caps the list", () => {
    const r = listZip(zip(["a", "b", "c"]), 2)!;
    expect(r.entries).toHaveLength(2);
    expect(r.truncated).toBe(true);
    expect(r.total).toBe(3);
  });
  it("is null for anything else", () => { expect(listZip(new Uint8Array(100))).toBeNull(); });
});
