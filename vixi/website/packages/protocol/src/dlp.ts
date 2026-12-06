// DLP detectors for Vixi AI for Work (ENTERPRISE §2.7, §6.8; CONTRACT §3 "DLP"). Pure and dependency-free so control
// (policy evaluate, workflow steps) and the web app share them. The LiteLLM guardrail
// (services/model-proxy/tavix_dlp.py) is a line-for-line python port; ../dlp.vectors.json is the parity suite both run.
//
// Detectors: secrets (known key formats + keyword/entropy), payment cards (Luhn), IBAN (mod 97), US SSN / Canadian SIN
// (Luhn), email addresses and phone numbers (PII), and a light health-terms check.
import { z } from "zod";

export const DLP_KINDS = ["secret", "card", "iban", "ssn", "sin", "email", "phone", "health"] as const;
export type DlpKind = (typeof DLP_KINDS)[number];
export type DlpCategory = "secret" | "financial" | "gov_id" | "pii" | "health";
export const DLP_ACTIONS = ["allow", "redact", "approve", "block"] as const;
export type DlpAction = (typeof DLP_ACTIONS)[number];

export const DLP_CATEGORY: Record<DlpKind, DlpCategory> = {
  secret: "secret", card: "financial", iban: "financial", ssn: "gov_id", sin: "gov_id", email: "pii", phone: "pii", health: "health",
};
/** Classification a finding raises the payload to (fed into risk sensitivity). */
export const DLP_SENSITIVITY: Record<DlpKind, "internal" | "confidential" | "restricted"> = {
  secret: "restricted", card: "restricted", iban: "confidential", ssn: "restricted", sin: "restricted", email: "internal", phone: "internal", health: "confidential",
};
/** Default org actions (orgs.settings.dlp.actions overrides per kind). */
export const DEFAULT_DLP_ACTIONS: Record<DlpKind, DlpAction> = {
  secret: "block", card: "block", iban: "approve", ssn: "approve", sin: "approve", email: "allow", phone: "allow", health: "approve",
};
const ACTION_RANK: Record<DlpAction, number> = { allow: 0, redact: 1, approve: 2, block: 3 };

/** orgs.settings.dlp (PUT /v1/orgs/current/dlp). */
export const DlpSettings = z.object({
  enabled: z.boolean().default(true),
  actions: z.object(Object.fromEntries(DLP_KINDS.map((k) => [k, z.enum(DLP_ACTIONS).optional()])) as Record<DlpKind, z.ZodOptional<z.ZodEnum<{ allow: "allow"; redact: "redact"; approve: "approve"; block: "block" }>>>).strict().default({}),
  /** Also scan prompts/outputs in the model proxy guardrail (redact secrets/cards, block per actions). */
  modelProxy: z.boolean().default(true),
}).strict();
export type DlpSettings = z.infer<typeof DlpSettings>;

export interface DlpFinding { kind: DlpKind; category: DlpCategory; start: number; end: number; preview: string }
export interface DlpPathFinding extends DlpFinding { path: string }

// ---------------------------------------------------------------- helpers

export function shannonEntropy(s: string): number {
  if (!s) return 0;
  const counts = new Map<string, number>();
  for (const ch of s) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let h = 0;
  for (const n of counts.values()) { const p = n / s.length; h -= p * Math.log2(p); }
  return h;
}

export function luhnValid(digits: string): boolean {
  if (!/^\d+$/.test(digits)) return false;
  let sum = 0;
  let dbl = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (dbl) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
    dbl = !dbl;
  }
  return sum % 10 === 0;
}

const IBAN_LENGTHS: Record<string, number> = {
  AD: 24, AE: 23, AT: 20, AZ: 28, BA: 20, BE: 16, BG: 22, BH: 22, BR: 29, CH: 21, CR: 22, CY: 28, CZ: 24, DE: 22, DK: 18, DO: 28,
  EE: 20, EG: 29, ES: 24, FI: 18, FO: 18, FR: 27, GB: 22, GE: 22, GI: 23, GL: 18, GR: 27, GT: 28, HR: 21, HU: 28, IE: 22, IL: 23,
  IS: 26, IT: 27, JO: 30, KW: 30, KZ: 20, LB: 28, LI: 21, LT: 20, LU: 20, LV: 21, MC: 27, MD: 24, ME: 22, MK: 19, MR: 27, MT: 31,
  MU: 30, NL: 18, NO: 15, PK: 24, PL: 28, PS: 29, PT: 25, QA: 29, RO: 24, RS: 22, SA: 24, SE: 24, SI: 19, SK: 24, SM: 27, TN: 24,
  TR: 26, UA: 29, VG: 24, XK: 20,
};

export function ibanValid(raw: string): boolean {
  const s = raw.replace(/\s+/g, "").toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(s)) return false;
  const len = IBAN_LENGTHS[s.slice(0, 2)];
  if (!len || len !== s.length) return false;
  const moved = s.slice(4) + s.slice(0, 4);
  let rem = 0;
  for (const ch of moved) {
    const v = ch >= "A" && ch <= "Z" ? String(ch.charCodeAt(0) - 55) : ch;
    for (const d of v) rem = (rem * 10 + (d.charCodeAt(0) - 48)) % 97;
  }
  return rem === 1;
}

function mask(s: string): string {
  const t = s.replace(/\s+/g, "");
  if (t.length <= 6) return "*".repeat(t.length);
  return `${t.slice(0, 2)}${"*".repeat(Math.min(12, t.length - 4))}${t.slice(-2)}`;
}

// ---------------------------------------------------------------- patterns

/** Known secret formats. Order matters only for overlap resolution (first wins). */
const SECRET_PATTERNS: RegExp[] = [
  /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY(?: BLOCK)?-----|$)/g,
  /\b(?:AKIA|ASIA|AGPA|AIDA|AROA|ANPA)[0-9A-Z]{16}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{36,255}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{60,255}\b/g,
  /\bglpat-[A-Za-z0-9_-]{20,}\b/g,
  /\bxox[abposr]-[A-Za-z0-9-]{10,}\b/g,
  /\bhttps:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/]{20,}/g,
  /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g,
  /\bwhsec_[A-Za-z0-9]{20,}\b/g,
  /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g,
  /\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}\b/g,
  /\bAIza[0-9A-Za-z_-]{35}\b/g,
  /\bya29\.[0-9A-Za-z_-]{20,}/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  /\bnpm_[A-Za-z0-9]{36}\b/g,
  /\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\b/g,
  /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp):\/\/[^\s:/@]+:[^\s@/]{6,}@[^\s]+/g,
];
/** `api_key = "…"`-style assignments; the value must look random (entropy ≥ 3.5 bits/char). */
const KEYWORD_SECRET = /\b(?:api[_-]?key|apikey|secret(?:[_-]?key)?|access[_-]?token|auth[_-]?token|client[_-]?secret|password|passwd|private[_-]?key|token)\b["']?\s*[:=]\s*["']?([A-Za-z0-9/+_=.-]{12,200})/gi;
/** Long opaque tokens on their own: ≥ 32 chars, mixed character classes, entropy ≥ 4.2. */
const OPAQUE_TOKEN = /\b[A-Za-z0-9_\-+/]{32,200}={0,2}/g;
const URL_SPAN = /\bhttps?:\/\/[^\s"'<>]+/gi;

const CARD = /(?<![\d-])(?:\d[ -]?){12,18}\d(?![\d-])/g;
const IBAN = /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]){11,30}\b/g;
const SSN = /\b(?!000|666|9\d\d)\d{3}-(?!00)\d{2}-(?!0000)\d{4}\b/g;
const SIN = /\b\d{3}[ -]\d{3}[ -]\d{3}\b/g;
const EMAIL = /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]{1,64}@(?:[A-Za-z0-9-]{1,63}\.){1,8}[A-Za-z]{2,24}\b/g; // bounded: a long run with no "@" must not go quadratic
const PHONE = /(?<![\w+-])(?:\+\d{1,3}[ .-]?)?(?:\(\d{2,4}\)[ .-]?|\d{2,4}[ .-])\d{3,4}[ .-]\d{3,4}(?![\w]|[ .-]\d)/g;
const HEALTH_TERMS = /\b(?:diagnos(?:is|ed|es)|prescri(?:ption|bed)|chemotherapy|oncolog\w*|cancer|tumou?r|HIV|AIDS|hepatitis|diabetes|insulin|depression|anxiety disorder|bipolar|schizophreni\w*|pregnan(?:t|cy)|medical record|patient id|MRN|ICD-10|HIPAA|PHI|blood test|mental health|psychiatr\w*|therapy session|medication|disabilit(?:y|ies))\b/gi;
const ICD10 = /\b[A-TV-Z]\d{2}\.\d{1,4}\b/g;

function cardPrefixOk(d: string): boolean {
  return /^4/.test(d) || /^5[1-5]/.test(d) || /^2(?:2[2-9]|[3-6]\d|7[01]|720)/.test(d) || /^3[47]/.test(d) || /^6(?:011|5|4[4-9])/.test(d) || /^3(?:0[0-5]|[68])/.test(d) || /^35(?:2[89]|[3-8])/.test(d);
}

const CARD_RUN = /(?<![\dA-Za-z])\d(?:[ -]?\d){12,}(?![\dA-Za-z])/g;

const CARD_SHAPES = ["4,4,4,4", "4,6,5", "4,4,4,4,3"]; // how a card is written with separators

/** One digit run (single spaces / dashes allowed) written like a card: one unseparated group of 13-19 digits (or such a
 *  number at the start of a longer group), or consecutive groups written 4-4-4-4, 4-6-5 or 4-4-4-4-3; each with a card
 *  brand prefix and a valid Luhn check. Arbitrary spans of groups are NOT tested: 3-7-7 order numbers (Amazon
 *  `403-1978347-8312021`) hold spans that pass prefix + Luhn by chance about 1 time in 10. */
function runHoldsCard(run: string): boolean {
  const groups = run.match(/\d+/g) ?? [];
  for (const g of groups) {
    for (let end = 13; end <= Math.min(g.length, 19); end++) {
      const w = g.slice(0, end);
      if (cardPrefixOk(w) && luhnValid(w)) return true;
    }
  }
  for (let i = 0; i < groups.length; i++) {
    for (const shape of CARD_SHAPES) {
      const seq = groups.slice(i, i + shape.split(",").length);
      const num = seq.join("");
      if (seq.map((g) => g.length).join(",") === shape && cardPrefixOk(num) && luhnValid(num)) return true;
    }
  }
  return false;
}

/** The value holds a payment card number, alone or inside other text (`4242 4242 4242 4242`, `ord 4242-4242-4242-4242`);
 *  real order numbers (`QA-1793286745385`, `113-1234567-1234567`) don't. A merchant's order reference is refused when it
 *  does (same rule as `holds_card_number` in payments.py, used by agent.py). */
export function holdsCardNumber(v: string): boolean {
  for (const m of v.slice(0, 1000).matchAll(CARD_RUN)) if (runHoldsCard(m[0])) return true;
  return false;
}

function isOpaqueSecret(tok: string): boolean {
  if (tok.length < 32) return false;
  if (/^[0-9a-f]+$/i.test(tok)) return false; // hashes / hex ids
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(tok)) return false; // uuids
  const classes = [/[a-z]/, /[A-Z]/, /\d/].filter((r) => r.test(tok)).length;
  if (classes < 3) return false;
  return shannonEntropy(tok) >= 4.2;
}

// ---------------------------------------------------------------- scan

/** Every finding in one string, sorted by position, overlaps removed (earlier / longer wins). */
export function scanText(text: string, opaque = true): DlpFinding[] {
  if (!text || typeof text !== "string") return [];
  const out: DlpFinding[] = [];
  const push = (kind: DlpKind, start: number, end: number) => {
    out.push({ kind, category: DLP_CATEGORY[kind], start, end, preview: mask(text.slice(start, end)) });
  };
  for (const re of SECRET_PATTERNS) for (const m of text.matchAll(re)) push("secret", m.index!, m.index! + m[0].length);
  for (const m of text.matchAll(KEYWORD_SECRET)) {
    const v = m[1]!;
    if (shannonEntropy(v) >= 3.5 && /\d/.test(v) && /[A-Za-z]/.test(v)) {
      const s = m.index! + m[0].length - v.length;
      push("secret", s, s + v.length);
    }
  }
  // Long random-looking runs inside a URL are paths and ids (a gist, a document link), not secrets; secrets in URLs
  // are caught by their known formats and by key=value assignments above.
  const urls = [...text.matchAll(URL_SPAN)].map((m) => [m.index!, m.index! + m[0].length] as const);
  for (const m of opaque ? text.matchAll(OPAQUE_TOKEN) : []) {
    if (urls.some(([a, b]) => m.index! >= a && m.index! + m[0].length <= b)) continue;
    if (isOpaqueSecret(m[0])) push("secret", m.index!, m.index! + m[0].length);
  }
  for (const m of text.matchAll(CARD)) {
    const d = m[0].replace(/[ -]/g, "");
    if (d.length >= 13 && d.length <= 19 && cardPrefixOk(d) && luhnValid(d)) push("card", m.index!, m.index! + m[0].length);
  }
  for (const m of text.matchAll(IBAN)) {
    // The match may run into following uppercase words: take exactly the country's IBAN length.
    const len = IBAN_LENGTHS[m[0].slice(0, 2)];
    if (!len) continue;
    let n = 0, i = 0;
    while (i < m[0].length && n < len) { if (m[0][i] !== " ") n++; i++; }
    if (n === len && ibanValid(m[0].slice(0, i))) push("iban", m.index!, m.index! + i);
  }
  for (const m of text.matchAll(SSN)) push("ssn", m.index!, m.index! + m[0].length);
  for (const m of text.matchAll(SIN)) {
    const d = m[0].replace(/[ -]/g, "");
    if (/^[1-79]/.test(d) && luhnValid(d)) push("sin", m.index!, m.index! + m[0].length);
  }
  for (const m of text.matchAll(EMAIL)) push("email", m.index!, m.index! + m[0].length);
  for (const m of text.matchAll(PHONE)) {
    const digits = m[0].replace(/\D/g, "");
    if (digits.length >= 10 && digits.length <= 15) push("phone", m.index!, m.index! + m[0].length);
  }
  const health = [...text.matchAll(HEALTH_TERMS)];
  const icd = [...text.matchAll(ICD10)];
  // Light: one ICD-10 code or MRN, or two distinct health terms.
  const distinct = new Set(health.map((m) => m[0].toLowerCase()));
  if (icd.length || distinct.size >= 2 || health.some((m) => /^(mrn|medical record|patient id)$/i.test(m[0]))) {
    for (const m of [...health, ...icd]) push("health", m.index!, m.index! + m[0].length);
  }
  // Resolve overlaps: sort by start, then longer first; drop anything inside an accepted span.
  out.sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start));
  const kept: DlpFinding[] = [];
  let end = -1;
  for (const f of out) {
    if (f.start < end) continue;
    kept.push(f);
    end = f.end;
  }
  return kept;
}

/** Keys whose values are ids: long random-looking tokens there are not secrets, but structured data (cards, keys in a known format, emails…) still is. */
const ID_KEYS = new Set(["fileId", "blobKey", "evidenceRef", "id", "runId", "taskId", "approvalId"]);

/** Findings in every string of a JSON-ish value, with their path (`a.b[2]`). Depth- and size-bounded. */
export function scanValue(v: unknown, path = "", depth = 0, out: DlpPathFinding[] = [], opaque = true): DlpPathFinding[] {
  if (out.length >= 200 || depth > 8) return out;
  if (typeof v === "string") {
    for (const f of scanText(v.length > 200_000 ? v.slice(0, 200_000) : v, opaque)) out.push({ ...f, path });
  } else if (Array.isArray(v)) {
    v.slice(0, 500).forEach((x, i) => scanValue(x, `${path}[${i}]`, depth + 1, out, opaque));
  } else if (v && typeof v === "object") {
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      const at = path ? `${path}.${k}` : k;
      // The key itself is data too (`{"4111 1111 1111 1111": 1}`); ids as keys are common, so no opaque-token check there.
      if (!ID_KEYS.has(k)) scanValue(k, at, depth + 1, out, false);
      scanValue(x, at, depth + 1, out, opaque && !ID_KEYS.has(k));
    }
  }
  return out;
}

export const redactionLabel = (kind: DlpKind) => `[REDACTED:${kind}]`;

/** Replaces the findings of `kinds` (default: all) with `[REDACTED:<kind>]`. */
export function redactText(text: string, kinds?: readonly DlpKind[], opaque = true): string {
  const fs = scanText(text, opaque).filter((f) => !kinds || kinds.includes(f.kind));
  let out = "";
  let at = 0;
  for (const f of fs) { out += text.slice(at, f.start) + redactionLabel(f.kind); at = f.end; }
  return out + text.slice(at);
}

export function redactValue<T>(v: T, kinds?: readonly DlpKind[], depth = 0, opaque = true): T {
  if (depth > 8) return v;
  if (typeof v === "string") return redactText(v, kinds, opaque) as T;
  if (Array.isArray(v)) return v.map((x) => redactValue(x, kinds, depth + 1, opaque)) as T;
  if (v && typeof v === "object") {
    return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [
      ID_KEYS.has(k) ? k : redactText(k, kinds, false), redactValue(x, kinds, depth + 1, opaque && !ID_KEYS.has(k)),
    ])) as T;
  }
  return v;
}

export interface DlpVerdict {
  action: DlpAction;
  findings: Array<{ kind: DlpKind; count: number; action: DlpAction; paths: string[] }>;
  /** Highest classification implied by the findings (null when none). */
  classification: "internal" | "confidential" | "restricted" | null;
  /** Kinds to redact when action is `redact` (the strictest action wins overall). */
  redactKinds: DlpKind[];
  reason: string;
}

const CLASS_RANK = { internal: 1, confidential: 2, restricted: 3 } as const;
const KIND_LABEL: Record<DlpKind, string> = {
  secret: "a secret or API key", card: "a payment card number", iban: "a bank account number (IBAN)", ssn: "a US Social Security number",
  sin: "a Canadian Social Insurance Number", email: "email addresses", phone: "phone numbers", health: "health information",
};

/** Applies org DLP settings to a payload: the strictest per-kind action wins. */
export function dlpVerdict(v: unknown, settings?: Partial<DlpSettings> | null): DlpVerdict {
  const none: DlpVerdict = { action: "allow", findings: [], classification: null, redactKinds: [], reason: "" };
  if (settings && settings.enabled === false) return none;
  const found = scanValue(v);
  if (!found.length) return none;
  const by = new Map<DlpKind, { count: number; paths: Set<string> }>();
  for (const f of found) {
    const e = by.get(f.kind) ?? { count: 0, paths: new Set<string>() };
    e.count++; e.paths.add(f.path);
    by.set(f.kind, e);
  }
  const actions = { ...DEFAULT_DLP_ACTIONS, ...Object.fromEntries(Object.entries(settings?.actions ?? {}).filter(([, a]) => !!a)) } as Record<DlpKind, DlpAction>;
  let action: DlpAction = "allow";
  let cls: DlpVerdict["classification"] = null;
  const findings: DlpVerdict["findings"] = [];
  for (const [kind, e] of by) {
    const a = actions[kind];
    if (ACTION_RANK[a] > ACTION_RANK[action]) action = a;
    const c = DLP_SENSITIVITY[kind];
    if (!cls || CLASS_RANK[c] > CLASS_RANK[cls]) cls = c;
    findings.push({ kind, count: e.count, action: a, paths: [...e.paths].slice(0, 10) });
  }
  findings.sort((a, b) => ACTION_RANK[b.action] - ACTION_RANK[a.action]);
  const worst = findings.filter((f) => f.action === action).map((f) => KIND_LABEL[f.kind]);
  const reason = action === "allow" ? "" : `The content includes ${worst.join(" and ")}.`;
  return { action, findings, classification: cls, redactKinds: findings.filter((f) => f.action === "redact").map((f) => f.kind), reason };
}
