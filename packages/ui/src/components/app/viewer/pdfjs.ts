// PDF.js for every host: one module worker per app session, loaded only when a document opens. The legacy build plus
// pdf-polyfills also runs in older WebKit (the iOS app supports iOS 16). Worker and data files are bundled with the app
// (never a CDN): the worker is a module of this package (../pdf-worker.ts), the JBIG2/JPEG 2000 decoders, CMaps, fonts and
// ICC profiles are served by every host at /pdfjs/<version>/ (packages/ui/scripts/pdfjs-assets.mjs).
export type PdfJs = typeof import("pdfjs-dist/legacy/build/pdf.mjs");

let pdfjsP: Promise<PdfJs> | null = null;
export function pdfjs(): Promise<PdfJs> {
  if (!pdfjsP) {
    pdfjsP = import("../pdf-polyfills").then(() => import("pdfjs-dist/legacy/build/pdf.mjs")).then((m) => {
      if (!m.GlobalWorkerOptions.workerPort) {
        m.GlobalWorkerOptions.workerPort = new Worker(new URL("../pdf-worker.ts", import.meta.url), { type: "module" });
      }
      return m;
    });
    pdfjsP.catch(() => { pdfjsP = null; });
  }
  return pdfjsP;
}

/** Where PDF.js finds its data files (see above). */
export function pdfAssetUrls(version: string, base: string): { wasmUrl: string; cMapUrl: string; standardFontDataUrl: string; iccUrl: string } {
  const root = new URL(`/pdfjs/${version}/`, base).href;
  return { wasmUrl: `${root}wasm/`, cMapUrl: `${root}cmaps/`, standardFontDataUrl: `${root}standard_fonts/`, iccUrl: `${root}iccs/` };
}

export type PdfFailure = "locked" | "failed";
