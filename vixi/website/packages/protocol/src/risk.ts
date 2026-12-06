// Tool risk scoring and policy decisions (docs/enterprise/CONTRACT.md §3).
// The table lives in ../risk.json and is shared with the python plugin (hermes_cloud/hermes_plugin/risk.py, which
// embeds a copy checked by pytest). Keep this file and risk.py line-for-line equivalent; ../risk.vectors.json is the
// parity suite both run.
import table from "../risk.json" with { type: "json" };

export type Action = "read" | "draft" | "write-internal" | "send" | "post" | "delete" | "pay";
export type Reach = "self" | "team" | "company" | "external";
export type Classification = "public" | "internal" | "confidential" | "restricted";
export type Mode = "manual" | "smart" | "auto";
export type Stage = "draft" | "shadow" | "supervised" | "autonomous" | "paused" | "retired";
export type DecisionKind = "allow" | "approve" | "deny" | "propose";

export interface Risk { reversibility: number; money: number; reach: number; sensitivity: number; blast: number; score: number }

interface Rule { when: Record<string, string | string[]>; action: Action; reach: Reach }
interface ToolDef {
  action: Action; reach: Reach; rules?: Rule[]; recipients?: boolean; egress?: boolean; shadowSafe?: boolean;
  amountArg?: string; amountMinorArg?: string;
}
interface RiskTable {
  version: number;
  actions: Record<Action, number>;
  reach: Record<Reach, number>;
  classifications: Record<Classification, number>;
  moneyMinorBreaks: number[];
  blastBreaks: number[];
  weights: Record<Exclude<keyof Risk, "score">, number>;
  modeThresholds: Record<Mode, number>;
  modeStrictness: Mode[];
  stages: Record<Stage, "propose" | "supervised" | "policy" | "deny">;
  supervisedThreshold: number;
  default: ToolDef;
  tools: Record<string, ToolDef>;
}

export const RISK_TABLE = table as unknown as RiskTable;

export interface ToolProfile {
  tool: string; action: Action; reach: Reach; readOnly: boolean; egress: boolean; shadowSafe: boolean;
  recipients: string[]; known: boolean;
}

/** Org policy rules (policies.rules): `mode` is the ceiling, `deny`/`approve` are tool globs (`*` wildcard). */
export interface PolicyRules { mode?: Mode; deny?: string[]; approve?: string[] }

export interface RiskContext {
  orgDomains?: string[];
  tainted?: boolean;
  /** Highest classification seen in the run or attached to the request. */
  classification?: Classification | null;
}

export interface DecideContext extends RiskContext {
  userMode?: Mode | null;
  policy?: PolicyRules | null;
  stage?: Stage | null;
  /** An existing approvals.deny floor matched this call. */
  floorDenied?: boolean;
}

export interface Decision { decision: DecisionKind; reason: string; risk: Risk; profile: ToolProfile }

const EMAIL_RE = /[A-Za-z0-9._%+-]+@((?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,})/g;
const LIST_KEYS = new Set(["to", "cc", "bcc", "recipients", "ids", "records", "users", "channels", "targets", "documents"]);

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function matches(cond: string | string[], present: boolean, value: unknown): boolean {
  if (Array.isArray(cond)) {
    if (!present) return cond.includes("*missing");
    const s = String(value).toLowerCase();
    return cond.some((c) => c !== "*missing" && c.toLowerCase() === s);
  }
  return present && typeof value === "string" && new RegExp(cond, "i").test(value);
}

function b64urlDecode(s: string): string | null {
  if (!/^[A-Za-z0-9_\-+/=]+$/.test(s)) return null;
  let t = s.replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, "");
  if (t.length % 4 === 1) return null;
  t += "=".repeat((4 - (t.length % 4)) % 4);
  try {
    return globalThis.atob(t);
  } catch {
    return null;
  }
}

function walkStrings(v: unknown, out: string[], key = ""): void {
  if (typeof v === "string") {
    out.push(v);
    if (key === "raw") {
      const dec = b64urlDecode(v);
      if (dec) out.push(dec);
    }
  } else if (Array.isArray(v)) {
    for (const x of v) walkStrings(x, out, key);
  } else if (isObj(v)) {
    for (const k of Object.keys(v)) walkStrings(v[k], out, k);
  }
}

/** Unique lower-cased email addresses anywhere in the args (and in a base64url `raw` MIME message). */
export function findRecipients(args: unknown): string[] {
  const strings: string[] = [];
  walkStrings(args, strings);
  const seen = new Set<string>();
  for (const s of strings) for (const m of s.matchAll(EMAIL_RE)) seen.add(m[0].toLowerCase());
  return [...seen].sort();
}

export function inOrg(emailOrDomain: string, orgDomains: string[] | undefined): boolean {
  const d = emailOrDomain.toLowerCase().split("@").pop() ?? "";
  return (orgDomains ?? []).some((o) => {
    const od = o.toLowerCase().replace(/^\.+/, "");
    return od !== "" && (d === od || d.endsWith("." + od));
  });
}

export function classifyTool(tool: string, args: Record<string, unknown> | null | undefined): ToolProfile {
  const a = isObj(args) ? args : {};
  const def = RISK_TABLE.tools[tool];
  const base = def ?? RISK_TABLE.default;
  let action = base.action;
  let reach = base.reach;
  for (const rule of base.rules ?? []) {
    const ok = Object.entries(rule.when).every(([k, cond]) => matches(cond, k in a && a[k] != null, a[k]));
    if (ok) {
      action = rule.action;
      reach = rule.reach;
      break;
    }
  }
  const recipients = base.recipients && action !== "read" ? findRecipients(a) : [];
  return {
    tool, action, reach, readOnly: action === "read", egress: !!base.egress, shadowSafe: !!base.shadowSafe,
    recipients, known: def !== undefined,
  };
}

function bucket(n: number, breaks: number[]): number {
  let i = 0;
  while (i < breaks.length && n >= breaks[i]) i += 1;
  return i;
}

/**
 * An amount the model typed as text ("$50,000", "USD 50000", "50 000", "50.000,00", "12,50"): the largest number in it.
 * Of two separators the last is the decimal point; a lone one followed by exactly 3 digits is a thousands separator
 * (the larger reading, since this decides whether money needs approval). null when there is no digit at all.
 */
export function parseAmountText(s: string): number | null {
  const toks = s.replace(/[\s\u00a0\u202f']/g, "").match(/[0-9][0-9.,]*/g);
  if (!toks) return null;
  let best = 0;
  for (const tok of toks) {
    const dot = tok.lastIndexOf("."), comma = tok.lastIndexOf(",");
    let dec = "";
    if (dot >= 0 && comma >= 0) dec = dot > comma ? "." : ",";
    else if (dot >= 0 || comma >= 0) {
      const sep = dot >= 0 ? "." : ",";
      const at = tok.lastIndexOf(sep);
      const once = tok.indexOf(sep) === at;
      const intPart = tok.slice(0, at);
      if (once && !(tok.length - at - 1 === 3 && intPart !== "0")) dec = sep;
    }
    const n = Number(dec ? tok.slice(0, tok.lastIndexOf(dec)).replace(/[.,]/g, "") + "." + tok.slice(tok.lastIndexOf(dec) + 1) : tok.replace(/[.,]/g, ""));
    if (Number.isFinite(n) && n > best) best = n;
  }
  return best;
}

function amountMinor(def: ToolDef, a: Record<string, unknown>): number {
  if (def.amountMinorArg && typeof a[def.amountMinorArg] === "number") return Math.max(0, a[def.amountMinorArg] as number);
  if (!def.amountArg) return 0;
  const v = a[def.amountArg];
  // Text with no digits at all ("a lot") is an unknown amount: the top money bucket, never "no money".
  if (typeof v === "string" && v.trim() !== "" && parseAmountText(v) === null) return Number.MAX_SAFE_INTEGER;
  const n = typeof v === "number" ? v : typeof v === "string" ? parseAmountText(v) ?? 0 : NaN;
  return Number.isFinite(n) && n > 0 ? Math.floor(n * 100 + 0.5) : 0;
}

function maxClassification(args: unknown, ctx: RiskContext): number {
  const cls = RISK_TABLE.classifications as Record<string, number>;
  let best = ctx.classification && ctx.classification in cls ? cls[ctx.classification] : 0;
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (isObj(v)) {
      for (const [k, x] of Object.entries(v)) {
        if (k === "classification" && typeof x === "string" && x.toLowerCase() in cls) best = Math.max(best, cls[x.toLowerCase()]);
        else walk(x);
      }
    }
  };
  walk(args);
  return best;
}

export function scoreRisk(tool: string, args: Record<string, unknown> | null | undefined, ctx: RiskContext = {},
  profile?: ToolProfile): Risk {
  const a = isObj(args) ? args : {};
  const p = profile ?? classifyTool(tool, a);
  const def = RISK_TABLE.tools[tool] ?? RISK_TABLE.default;
  let reversibility = RISK_TABLE.actions[p.action];
  if (p.egress && ctx.tainted) reversibility = Math.max(reversibility, RISK_TABLE.actions.send);
  let reach = RISK_TABLE.reach[p.reach];
  if (p.recipients.length) {
    reach = p.recipients.some((r) => !inOrg(r, ctx.orgDomains)) ? RISK_TABLE.reach.external : RISK_TABLE.reach.company;
  }
  const money = bucket(amountMinor(def, a), RISK_TABLE.moneyMinorBreaks);
  const sensitivity = maxClassification(a, ctx);
  let count = 0;
  if (!p.readOnly) {
    count = p.recipients.length || 1;
    for (const [k, v] of Object.entries(a)) if (LIST_KEYS.has(k) && Array.isArray(v)) count = Math.max(count, v.length);
  }
  const blast = bucket(count, RISK_TABLE.blastBreaks);
  const w = RISK_TABLE.weights;
  const moving = reversibility >= 1 || reach >= 1 || money >= 1;
  const raw = Math.max(w.reversibility * reversibility, w.money * money, w.reach * reach,
    moving ? w.sensitivity * sensitivity : 0, moving ? w.blast * blast : 0);
  const score = Math.min(3, Math.max(0, Math.floor(raw + 0.5)));
  return { reversibility, money, reach, sensitivity, blast, score };
}

export function globMatch(pattern: string, tool: string): boolean {
  const re = "^" + pattern.split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*") + "$";
  return new RegExp(re).test(tool);
}

/** The stricter of the user's mode and the org ceiling (manual is strictest). Unknown values are ignored. */
export function effectiveMode(userMode: Mode | null | undefined, ceiling: Mode | null | undefined): Mode {
  const order = RISK_TABLE.modeStrictness;
  const known = [userMode, ceiling].filter((m): m is Mode => !!m && order.includes(m));
  if (!known.length) return "smart";
  return known.reduce((a, b) => (order.indexOf(a) <= order.indexOf(b) ? a : b));
}

/** CONTRACT §3 decision, in order: deny rules → shadow proposal → taint → sensitivity → approve rules → stage → mode. */
export function decide(input: { tool: string; args?: Record<string, unknown> | null; ctx?: DecideContext }): Decision {
  const { tool } = input;
  const ctx = input.ctx ?? {};
  const args = isObj(input.args) ? input.args : {};
  const profile = classifyTool(tool, args);
  const risk = scoreRisk(tool, args, ctx, profile);
  const out = (decision: DecisionKind, reason: string): Decision => ({ decision, reason, risk, profile });
  const policy = ctx.policy ?? {};
  const stageRule = ctx.stage ? RISK_TABLE.stages[ctx.stage] : undefined;

  if (ctx.floorDenied) return out("deny", "Blocked by a safety rule that always applies.");
  if ((policy.deny ?? []).some((g) => globMatch(g, tool))) return out("deny", `Your organization's policy does not allow ${tool}.`);
  if (stageRule === "deny") return out("deny", `This teammate is ${ctx.stage} and cannot act.`);
  if (stageRule === "propose" && !profile.readOnly && !profile.shadowSafe) {
    return out("propose", "This teammate is in shadow mode: actions are proposed, not executed.");
  }
  if (ctx.tainted && (risk.reversibility >= 2 || risk.reach === 3)) {
    return out("approve", "This run read content from outside the organization, so this action needs approval.");
  }
  if (risk.sensitivity >= RISK_TABLE.classifications.confidential && risk.reach === 3) {
    return out("approve", "Confidential information would leave the organization, so this action needs approval.");
  }
  if ((policy.approve ?? []).some((g) => globMatch(g, tool))) return out("approve", `Your organization requires approval for ${tool}.`);
  // Shadow-safe tools (report_to_owner, propose) run even in shadow mode; supervised is never stricter than shadow.
  if (stageRule === "supervised" && !profile.shadowSafe && risk.score >= RISK_TABLE.supervisedThreshold) {
    return out("approve", "This teammate is supervised: actions need approval.");
  }
  const mode = effectiveMode(ctx.userMode, policy.mode);
  if (risk.score >= RISK_TABLE.modeThresholds[mode]) return out("approve", `Risk ${risk.score} needs approval in ${mode} mode.`);
  return out("allow", "Within policy.");
}
