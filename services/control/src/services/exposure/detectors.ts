// DLP-like content detectors for the Exposure report (E1.7): secrets, PII, financial data and HR content. Pure and
// conservative: a finding needs a strong signal (a checksum, a known key format, or several HR terms together), because
// a noisy report is ignored. Samples are always redacted; a full secret is never stored or returned.

export type Category = "secret" | "pii" | "financial" | "hr";
export type Severity = "low" | "medium" | "high" | "critical";
export interface Hit { category: Category; type: string; label: string; sample: string }

export const SEVERITY_RANK: Record<Severity, number> = { critical: 0, high: 1, medium: 2, low: 3 };
export const maxSeverity = (a: Severity, b: Severity): Severity => (SEVERITY_RANK[a] <= SEVERITY_RANK[b] ? a : b);

const redact = (s: string) => (s.length <= 8 ? `${s.slice(0, 2)}…` : `${s.slice(0, 4)}…${s.slice(-4)}`);

function luhn(digits: string) {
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
function ibanValid(raw: string) {
  const s = raw.replace(/\s+/g, "").toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(s)) return false;
  const moved = (s.slice(4) + s.slice(0, 4)).replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55));
  let rem = 0;
  for (const ch of moved) rem = (rem * 10 + Number(ch)) % 97;
  return rem === 1;
}

interface SecretRule { type: string; label: string; re: RegExp; group?: number }
const SECRET_RULES: SecretRule[] = [
  { type: "aws_access_key", label: "an AWS access key", re: /\b((?:AKIA|ASIA)[0-9A-Z]{16})\b/g },
  { type: "aws_secret_key", label: "an AWS secret key", re: /aws_?secret_?access_?key["'\s]*[:=]\s*["']?([A-Za-z0-9/+=]{40})\b/gi, group: 1 },
  { type: "github_token", label: "a GitHub token", re: /\b((?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{50,})\b/g },
  { type: "slack_token", label: "a Slack token", re: /\b(xox[abprs]-[A-Za-z0-9-]{10,})\b/g },
  { type: "slack_webhook", label: "a Slack webhook URL", re: /(https:\/\/hooks\.slack\.com\/services\/T[A-Z0-9]+\/B[A-Z0-9]+\/[A-Za-z0-9]{20,})/g },
  { type: "stripe_key", label: "a Stripe secret key", re: /\b((?:sk|rk)_live_[A-Za-z0-9]{16,})\b/g },
  { type: "google_api_key", label: "a Google API key", re: /\b(AIza[0-9A-Za-z_-]{35})\b/g },
  { type: "anthropic_key", label: "an Anthropic API key", re: /\b(sk-ant-[A-Za-z0-9_-]{20,})\b/g },
  { type: "openai_key", label: "an OpenAI API key", re: /\b(sk-(?:proj-)?[A-Za-z0-9_-]{32,})\b/g },
  { type: "private_key", label: "a private key", re: /(-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----)/g },
  { type: "password", label: "a password", re: /\b(?:password|passwd|pwd|db_pass(?:word)?)\b["'\s]*[:=]\s*["']?([^\s"'<>]{8,64})/gi, group: 1 },
  { type: "connection_string", label: "a database password in a connection string", re: /\b((?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp):\/\/[^:\s/]+:[^@\s/]{6,}@[^\s/]+)/gi },
];
const PASSWORD_PLACEHOLDER = /^(?:\*+|x+|changeme|password|yourpassword|example|placeholder|<[^>]*>|\$\{[^}]*\}|\{\{[^}]*\}\}|redacted|\.{3,}|null|none|true|false)$/i;

const HR_STRONG = [/performance review/i, /salary bands?/i, /termination letter/i, /disciplinary (?:action|hearing|notice)/i, /\bpayroll\b/i, /performance improvement plan|\bPIP\b/, /background check/i, /medical leave/i, /severance/i];
const HR_WEAK = [/\bsalar(?:y|ies)\b/i, /\bcompensation\b/i, /\bbonus(?:es)?\b/i, /\boffer letter\b/i, /\bterminat(?:e|ion)\b/i, /\bemployee id\b/i, /\bdate of birth\b/i, /\bhome address\b/i, /\bequity grant\b/i, /\bgrievance\b/i];
const FIN_TERMS = /\b(?:routing (?:number|no\.?)|account (?:number|no\.?)|swift(?: code)?|bic|wire instructions|sort code|tax id|EIN)\b[^\n]{0,40}?\b\d[\d -]{5,}\d\b/i;

/** Every detector over `text` (first 400 kB). Deduplicated by type + sample. */
export function detect(text: string, only?: Category[]): Hit[] {
  const t = text.length > 400_000 ? text.slice(0, 400_000) : text;
  const hits: Hit[] = [];
  const seen = new Set<string>();
  const add = (h: Hit) => { const k = `${h.type}:${h.sample}`; if (!seen.has(k) && (!only || only.includes(h.category))) { seen.add(k); hits.push(h); } };
  if (!only || only.includes("secret")) {
    for (const r of SECRET_RULES) {
      for (const m of t.matchAll(r.re)) {
        const v = m[r.group ?? 1] ?? m[0];
        if (r.type === "password" && (PASSWORD_PLACEHOLDER.test(v) || /^[a-z]+$/.test(v))) continue;
        add({ category: "secret", type: r.type, label: r.label, sample: r.type === "private_key" ? "-----BEGIN … PRIVATE KEY-----" : redact(v) });
      }
    }
  }
  if (!only || only.includes("pii") || only.includes("financial")) {
    for (const m of t.matchAll(/\b(\d{3})-(\d{2})-(\d{4})\b/g)) {
      const [area, group, serial] = [m[1]!, m[2]!, m[3]!];
      if (area === "000" || area === "666" || area >= "900" || group === "00" || serial === "0000") continue;
      if (/(?:ssn|social security|soc\.? sec)/i.test(t.slice(Math.max(0, m.index! - 80), m.index! + 20)) || /\bSSN\b/i.test(t)) add({ category: "pii", type: "ssn", label: "a US Social Security number", sample: `***-**-${serial}` });
    }
    for (const m of t.matchAll(/\b(\d{3})[ -](\d{3})[ -](\d{3})\b/g)) {
      const d = `${m[1]}${m[2]}${m[3]}`;
      if (luhn(d) && /\b(?:SIN|social insurance)\b/i.test(t.slice(Math.max(0, m.index! - 80), m.index! + 20))) add({ category: "pii", type: "sin", label: "a Canadian Social Insurance number", sample: `***-***-${m[3]}` });
    }
    for (const m of t.matchAll(/\b(?:\d[ -]?){13,19}\b/g)) {
      const d = m[0].replace(/[ -]/g, "");
      if (d.length < 13 || d.length > 19 || !/^(?:4|5[1-5]|2[2-7]|3[47]|6(?:011|5))/.test(d) || !luhn(d) || /^(\d)\1+$/.test(d)) continue;
      add({ category: "financial", type: "card_number", label: "a payment card number", sample: `****${d.slice(-4)}` });
    }
    for (const m of t.matchAll(/\b([A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,4})?)\b/g)) {
      if (ibanValid(m[1]!)) add({ category: "financial", type: "iban", label: "a bank account (IBAN)", sample: redact(m[1]!.replace(/\s+/g, "")) });
    }
    const fin = FIN_TERMS.exec(t);
    if (fin) add({ category: "financial", type: "bank_details", label: "bank account details", sample: redact(fin[0].replace(/\D/g, "")) });
  }
  if (!only || only.includes("hr")) {
    const strong = HR_STRONG.filter((r) => r.test(t));
    const weak = HR_WEAK.filter((r) => r.test(t));
    if (strong.length >= 1 && strong.length + weak.length >= 2) add({ category: "hr", type: "hr_content", label: "HR records (pay, reviews or personnel matters)", sample: (strong[0]!.exec(t)?.[0] ?? "").slice(0, 40) });
  }
  return hits;
}

export const categoriesOf = (hits: Hit[]) => [...new Set(hits.map((h) => h.category))] as Category[];

/** "an AWS access key (AKIA…7QX2) and a payment card number (****4242)" */
export function describeHits(hits: Hit[], max = 3) {
  const parts = hits.slice(0, max).map((h) => `${h.label} (${h.sample})`);
  const more = hits.length - parts.length;
  if (more > 0) parts.push(`${more} more`);
  return parts.length <= 1 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

export type Exposure = "public" | "org" | "everyone_group" | "external" | "stale" | "public_channel" | "ext_channel" | "published";

/**
 * The severity model. Rows: how far the content reaches; columns: what it contains. null = not worth a finding.
 *
 *                       secret     pii/financial   hr        nothing sensitive
 *   public (link/repo)  critical   critical        high      —
 *   published (web)     critical   critical        high      medium
 *   everyone group      high       medium          high      —
 *   org-wide            high       medium          medium    —
 *   external guest      high       high            high      medium (high when they can edit)
 *   stale share         medium     medium          medium    low
 *   public channel      high       —               —         —    (critical when the channel is Slack Connect)
 *   Slack Connect       high       high            high      medium
 */
export function severityFor(exposure: Exposure, cats: Category[], o: { canEdit?: boolean; extShared?: boolean } = {}): Severity | null {
  const secret = cats.includes("secret");
  const piiFin = cats.includes("pii") || cats.includes("financial");
  const hr = cats.includes("hr");
  const any = secret || piiFin || hr;
  switch (exposure) {
    case "public": return secret || piiFin ? "critical" : hr ? "high" : null;
    case "published": return secret || piiFin ? "critical" : hr ? "high" : "medium";
    case "everyone_group": return secret || hr ? "high" : piiFin ? "medium" : null;
    case "org": return secret ? "high" : piiFin || hr ? "medium" : null;
    case "external": return any || o.canEdit ? "high" : "medium";
    case "stale": return any ? "medium" : "low";
    case "public_channel": return secret ? (o.extShared ? "critical" : "high") : null;
    case "ext_channel": return any ? "high" : "medium";
  }
}
