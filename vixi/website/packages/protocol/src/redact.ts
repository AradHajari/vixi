// Strips secrets from text before it is stored in a log or sent in a problem or crash report. Conservative: when unsure,
// hide. One copy for every client: the phone app (apps/mobile/src/lib/trust/redact.ts re-exports it), the web/desktop/
// Capacitor crash screen (packages/ui/src/lib/crash-report.ts) and the admin console's crash screen. POST /v1/feedback
// refuses a note that still looks like a credential (services/control/src/routes/feedback.ts SECRET_RE), so anything that
// rule matches must be hidden here first.
const RULES: Array<[RegExp, string]> = [
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer [hidden]"],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, "[hidden]"], // JWT
  [/\b(?:sk|pk|rk|xox[abp]|gh[pousr]|AKIA|AIza)[-_A-Za-z0-9]{12,}/g, "[hidden]"], // provider keys
  [/\b(password|passwd|pwd|secret|token|api[_-]?key|authorization|auth|cookie|session[_-]?id)\b(\s*[:=]\s*)("[^"]*"|'[^']*'|\S+)/gi, "$1$2[hidden]"],
  [/(--(?:password|token|secret|api-key)[= ])\S+/gi, "$1[hidden]"],
  [/\b[A-Fa-f0-9]{32,}\b/g, "[hidden]"],
  [/\b[A-Za-z0-9+/_-]{40,}={0,2}/g, "[hidden]"],
  [/\b(?:\d[ -]?){12,18}\d\b/g, "[hidden]"], // card-like numbers
  [/([?&](?:token|code|key|secret|access_token|refresh_token|sig|signature)=)[^&\s]+/gi, "$1[hidden]"],
];

export function redactSecrets(s: string): string {
  let out = s;
  for (const [re, to] of RULES) out = out.replace(re, to);
  return out;
}

/** Redacts, collapses whitespace and shortens to `max` characters (with an ellipsis). */
export function safeClip(s: string, max: number): string {
  const t = redactSecrets(s).replace(/\s+/g, " ").trim();
  return t.length > max ? t.slice(0, max - 1).trimEnd() + "…" : t;
}
