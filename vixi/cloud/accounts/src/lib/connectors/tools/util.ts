import { ConnectorError } from "../types";

/** Small argument readers and encoders shared by the tool definitions. */

/** A non-empty string argument, or undefined. */
export function s(v: unknown): string | undefined {
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  return typeof v === "string" && v.trim() ? v : undefined;
}

/** A required string argument (the schema already said so; a model can still omit it). */
export function need(v: unknown): string {
  const x = s(v);
  if (x === undefined) throw new ConnectorError("INVALID_ARGUMENTS", "A required argument is missing.");
  return x;
}

/** A string list argument; a single string counts as one item, a comma list is split. Header-safe. */
export function arr(v: unknown): string[] {
  const items = Array.isArray(v) ? v : typeof v === "string" ? v.split(",") : [];
  return items
    .map((x) => (typeof x === "string" || typeof x === "number" ? String(x).replace(/[\r\n]+/g, " ").trim() : ""))
    .filter(Boolean);
}

export function int(v: unknown, fallback: number, min: number, max: number): number {
  const n = typeof v === "string" ? Number.parseInt(v, 10) : typeof v === "number" ? Math.trunc(v) : Number.NaN;
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

export function bool(v: unknown): boolean {
  return v === true || v === "true";
}

/** `{ [key]: value }` when value is defined, else `{}`: for optional request fields. */
export function opt<K extends string, V>(key: K, value: V | undefined): Partial<Record<K, V>> {
  return value === undefined ? {} : ({ [key]: value } as Record<K, V>);
}

export function isDateOnly(v: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(v);
}

export function base64url(text: string): string {
  return Buffer.from(text, "utf8").toString("base64url");
}

/** An RFC 2047 encoded-word for a header value that is not plain ASCII; CR and LF are dropped. */
export function mimeHeader(value: string): string {
  const flat = value.replace(/[\r\n]+/g, " ");
  return /^[\x20-\x7e]*$/.test(flat) ? flat : `=?UTF-8?B?${Buffer.from(flat, "utf8").toString("base64")}?=`;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** Readable text from an HTML body: scripts and styles dropped, blocks become lines. */
export function stripHtml(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&(#\d+|[a-z]+);/gi, (m, e: string) =>
      e.startsWith("#") ? String.fromCodePoint(Number(e.slice(1))) : (ENTITIES[e.toLowerCase()] ?? m),
    )
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
