"use client";
// The full-screen file viewer (PDF, EPUB, zip, video...) opens on a click: split out of the first load (sf3-bundle).
import { lazyPart } from "../lazy-part";
export type { PreviewItem } from "./file-preview";
export const FilePreview = lazyPart(async () => (await import("./file-preview")).FilePreview, null);
