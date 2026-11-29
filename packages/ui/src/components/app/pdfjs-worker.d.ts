// pdfjs-dist ships no types for its worker build (pdf-worker.ts imports it).
declare module "pdfjs-dist/legacy/build/pdf.worker.min.mjs" {
  export const WorkerMessageHandler: unknown;
}
