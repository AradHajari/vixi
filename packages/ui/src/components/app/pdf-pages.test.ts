import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { pdfAssetUrls } from "./viewer/pdfjs";

describe("PDF.js data files", () => {
  it("live at /pdfjs/<installed version>/ on every host origin", () => {
    const version = JSON.parse(readFileSync(createRequire(import.meta.url).resolve("pdfjs-dist/package.json"), "utf8")).version;
    for (const base of ["https://www.example.com/app/files?x=1", "capacitor://localhost/app/files", "tauri://localhost/app"]) {
      const u = pdfAssetUrls(version, base);
      const root = new URL(`/pdfjs/${version}/`, base).href;
      expect(u).toEqual({ wasmUrl: `${root}wasm/`, cMapUrl: `${root}cmaps/`, standardFontDataUrl: `${root}standard_fonts/`, iccUrl: `${root}iccs/` });
    }
  });
});

describe("pdf-polyfills", () => {
  const P = Promise as unknown as { withResolvers?: unknown };
  const AB = ArrayBuffer.prototype as unknown as Record<string, unknown>;
  const saved = { wr: P.withResolvers, t: AB.transfer, tf: AB.transferToFixedLength };
  afterEach(() => {
    Object.defineProperty(Promise, "withResolvers", { value: saved.wr, configurable: true, writable: true });
    Object.defineProperty(ArrayBuffer.prototype, "transfer", { value: saved.t, configurable: true, writable: true });
    Object.defineProperty(ArrayBuffer.prototype, "transferToFixedLength", { value: saved.tf, configurable: true, writable: true });
  });
  it("adds Promise.withResolvers and ArrayBuffer#transferToFixedLength to engines without them (iOS 16 WebKit)", async () => {
    delete P.withResolvers;
    delete AB.transfer;
    delete AB.transferToFixedLength;
    vi.resetModules();
    await import("./pdf-polyfills");
    const { promise, resolve } = (Promise as unknown as { withResolvers: <T>() => { promise: Promise<T>; resolve: (v: T) => void } }).withResolvers<number>();
    resolve(7);
    await expect(promise).resolves.toBe(7);
    const buf = new Uint8Array([1, 2, 3, 4]).buffer as ArrayBuffer & { transferToFixedLength(n?: number): ArrayBuffer };
    expect([...new Uint8Array(buf.transferToFixedLength(2))]).toEqual([1, 2]);
    expect(buf.transferToFixedLength(6).byteLength).toBe(6);
  });
});
