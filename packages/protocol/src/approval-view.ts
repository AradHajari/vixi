// Plain-language view of an approval's argument preview. One formatter for web and mobile: never JSON, never "[object Object]".

export interface ApprovalFact { key: string; label: string; value: string }
export interface ApprovalView {
  /** Best "who or what" for a sentence: "Acme", "#sales", "dana@x.com". null when nothing reads as a target. */
  target: string | null;
  /** Readable rows, never JSON. Capped. */
  rows: ApprovalFact[];
  /** Number of rows cut by the cap. */
  hidden: number;
}

export interface HumanizeOpts {
  /** Overflow suffix, e.g. "+3 more". Lets callers localise; defaults to English. */
  more?: (n: number) => string;
  /** Cut each value at this many characters. */
  maxLen?: number;
}

const NAME_KEYS = ["name", "displayName", "title", "label", "subject"];
const ID_KEYS = ["email", "address", "id"];
const TARGET_KEYS = ["to", "recipient", "recipients", "customer", "payee", "vendor", "company", "account", "channel", "workspace", "contact", "email"];
const MAX_LEN = 160;

const norm = (k: string) => k.replace(/[_\-\s]/g, "").toLowerCase();
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 3) + "…" : s);
const scalar = (v: unknown): v is string | number | boolean => ["string", "number", "boolean"].includes(typeof v);

function scalarText(v: string | number | boolean): string {
  if (typeof v === "boolean") return v ? "Yes" : "No";
  return String(v).replace(/\s+/g, " ").trim();
}

function pick(o: Record<string, unknown>, keys: string[]): [string, string] | null {
  const byNorm = new Map(Object.keys(o).map((k) => [norm(k), k]));
  for (const want of keys) {
    const k = byNorm.get(norm(want));
    if (k !== undefined && scalar(o[k])) { const s = scalarText(o[k] as string | number | boolean); if (s) return [want, s]; }
  }
  return null;
}

function objectText(o: Record<string, unknown>): string {
  const named = pick(o, NAME_KEYS);
  if (named) {
    const mail = pick(o, ["email"]);
    return mail && mail[1] !== named[1] ? `${named[1]} <${mail[1]}>` : named[1];
  }
  const ident = pick(o, ID_KEYS);
  if (ident) return ident[1];
  const pairs: string[] = [];
  for (const [k, v] of Object.entries(o)) {
    if (!scalar(v)) continue;
    const s = scalarText(v);
    if (s) pairs.push(`${k.replace(/[_-]+/g, " ")}: ${s}`);
    if (pairs.length >= 3) break;
  }
  return pairs.join(", ");
}

/** A value as one short human string. "" means "nothing worth showing". */
export function humanizeValue(v: unknown, opts: HumanizeOpts = {}, depth = 0): string {
  const maxLen = opts.maxLen ?? MAX_LEN;
  const more = opts.more ?? ((n: number) => `+${n} more`);
  if (v === null || v === undefined) return "";
  if (scalar(v)) return clip(scalarText(v), maxLen);
  if (depth > 2) return "";
  if (Array.isArray(v)) {
    const items = v.map((x) => humanizeValue(x, opts, depth + 1)).filter(Boolean);
    const shown = items.length > 4 ? items.slice(0, 3) : items;
    const text = shown.join(", ") + (items.length > 4 ? `, ${more(items.length - 3)}` : "");
    return clip(text, maxLen);
  }
  if (typeof v === "object") return clip(objectText(v as Record<string, unknown>), maxLen);
  return "";
}

const INTERNAL = /^(_|idempotencykey$|execution)/i;
const label = (k: string) => {
  const words = k.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").trim().toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

export function approvalView(a: { tool?: string; argsPreview?: Record<string, unknown> | null }, max = 6, opts: HumanizeOpts = {}): ApprovalView {
  const args = a.argsPreview ?? {};
  const entries = Object.entries(args);
  let target: string | null = null;
  const byNorm = new Map(entries.map(([k, v]) => [norm(k), v]));
  for (const want of TARGET_KEYS) {
    if (!byNorm.has(norm(want))) continue;
    const s = humanizeValue(byNorm.get(norm(want)), opts);
    if (s) { target = s; break; }
  }
  const facts: ApprovalFact[] = [];
  for (const [k, v] of entries) {
    if (INTERNAL.test(k) || (k === "id" && entries.length === 1)) continue;
    const value = humanizeValue(v, opts);
    if (value) facts.push({ key: k, label: label(k), value });
  }
  return { target, rows: facts.slice(0, max), hidden: Math.max(0, facts.length - max) };
}
