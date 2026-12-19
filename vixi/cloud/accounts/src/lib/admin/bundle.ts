import { gunzipSync } from "node:zlib";

/**
 * A diagnostics bundle as the app uploads it (upstream `build_nous_bundle`): gzip of
 * `{ format: "hermes-debug-share/1", redacted, created, files: { label: text } }`. Secrets are
 * redacted on the user's machine before upload.
 */
export interface Bundle {
  format: string;
  redacted: boolean;
  created: string | null;
  files: { label: string; text: string }[];
}

const MAX_UNZIPPED = 64 * 1024 * 1024;

export function parseBundle(gz: Uint8Array): Bundle {
  const raw = gunzipSync(gz, { maxOutputLength: MAX_UNZIPPED }).toString("utf8");
  const doc = JSON.parse(raw) as { format?: unknown; redacted?: unknown; created?: unknown; files?: unknown };
  if (typeof doc.format !== "string" || !doc.files || typeof doc.files !== "object") {
    throw new Error("Not a diagnostics bundle (missing format or files).");
  }
  const files = Object.entries(doc.files as Record<string, unknown>)
    .filter((e): e is [string, string] => typeof e[1] === "string")
    .map(([label, text]) => ({ label, text }));
  return {
    format: doc.format,
    redacted: doc.redacted === true,
    created: typeof doc.created === "string" ? doc.created : null,
    files,
  };
}
