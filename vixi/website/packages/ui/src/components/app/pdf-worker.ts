// The PDF.js worker as a module of this package, so every bundler (Next/Turbopack, Vite for the Capacitor, Tauri and
// shell builds) emits it from the standard `new Worker(new URL("./pdf-worker.ts", import.meta.url))` pattern; a bare
// `pdfjs-dist/...` specifier inside new URL() is not resolved by Vite. The legacy build (core-js polyfills) plus
// pdf-polyfills runs in older WebKit too (iOS 16 app). Importing the worker build starts its message handler when it
// runs inside a worker; the reference below keeps the import from being tree-shaken.
import "./pdf-polyfills";
import { WorkerMessageHandler } from "pdfjs-dist/legacy/build/pdf.worker.min.mjs";

(globalThis as { pdfjsWorker?: unknown }).pdfjsWorker = { WorkerMessageHandler };
