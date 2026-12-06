"use client";
// Attachments for the composer. The upload queue is part of the per-chat draft (./draft-store.ts); the drag-and-drop
// zone lives in components/drop-zone.tsx (Work uses it too) and is re-exported here so chat imports stay put.
import "./composer.css";

export type { PendingFile } from "./draft-store";

export { DropZone, filesOf } from "../../drop-zone";
