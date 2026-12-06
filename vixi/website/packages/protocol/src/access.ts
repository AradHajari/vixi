// Least-privilege OAuth access (UX-CONN-6). A connection's `access` list names what Vixi may do there: entries without
// `write` are requested at first connect, `write` entries only when Vixi first needs them (one-tap Allow, incremental
// consent). `implies` keeps grants made under the old, broader scope lists valid, so nobody is asked to reconnect.
// The python plugin mirrors this (hermes_plugin/oauth_access.py); ../oauth-access.vectors.json is the parity suite.

export interface AccessRule { m: string[]; h?: string; p: string }
export interface ConnectionAccessDef { id: string; scopes: string[]; write?: boolean; rules?: AccessRule[] }
export interface AccessDefLike { scopes?: string[]; access?: ConnectionAccessDef[]; implies?: Record<string, string[]> }
export interface AccessItem { id: string; on: boolean; write: boolean }

const SCOPE_PREFIXES = ["https://www.googleapis.com/auth/", "https://graph.microsoft.com/"];
const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/** Provider scope → comparable form: Google/Graph URL prefixes stripped, lowercased. */
export function normScope(s: string): string {
  let v = s.trim();
  for (const p of SCOPE_PREFIXES) if (v.toLowerCase().startsWith(p.toLowerCase())) v = v.slice(p.length);
  return v.toLowerCase();
}

/** True when the grant is unknown (never recorded): treat everything as allowed, the provider error path catches gaps. */
const unknownGrant = (granted: string[] | null | undefined) => !granted || granted.includes("?");

/** The granted scopes plus everything they imply (transitively), normalized. */
export function expandGrant(def: AccessDefLike, granted: string[]): Set<string> {
  const have = new Set(granted.map(normScope));
  const implies = Object.entries(def.implies ?? {}).map(([k, v]) => [normScope(k), v.map(normScope)] as const);
  for (let changed = true; changed;) {
    changed = false;
    for (const [k, v] of implies) {
      if (!have.has(k)) continue;
      for (const s of v) if (!have.has(s)) { have.add(s); changed = true; }
    }
  }
  return have;
}

/** Per capability: is it allowed by the stored grant? Unknown grants count as all on. */
export function accessState(def: AccessDefLike, granted: string[] | null | undefined): AccessItem[] {
  const all = unknownGrant(granted);
  const have = all ? null : expandGrant(def, granted!);
  return (def.access ?? []).map((a) => ({ id: a.id, write: !!a.write, on: all || a.scopes.every((s) => have!.has(normScope(s))) }));
}

/** A read (non-write) capability is off: the user unticked it at consent. Neutral, never a warning. */
export const isLimited = (items: AccessItem[]) => items.some((a) => !a.write && !a.on);

/**
 * Scopes to request (catalog spelling; the provider's formatter adds prefixes).
 * - First connect (no grant): `scopes` + every non-write capability, or only the one read capability in `only` (incremental providers).
 * - `add` (a capability id, or "base" for the read set): incremental providers (Google, Dropbox) ask only for what is
 *   new, since the provider merges earlier grants; others re-ask for read + writes already on + the new one, so a
 *   re-consent never silently drops access the user gave before.
 */
export function requestScopes(def: AccessDefLike, opts: { add?: string; granted?: string[] | null; incremental: boolean; only?: string }): string[] {
  const access = def.access ?? [];
  const read = access.filter((a) => !a.write);
  const added = opts.add && opts.add !== "base" ? access.filter((a) => a.id === opts.add) : [];
  let picked: ConnectionAccessDef[];
  const only = opts.only ? read.filter((a) => a.id === opts.only) : [];
  if (only.length && opts.incremental) picked = only; // least privilege: a first connect for one read capability asks for that one alone
  else if (opts.incremental && opts.add && !unknownGrant(opts.granted)) {
    const on = new Set(accessState(def, opts.granted).filter((a) => a.on).map((a) => a.id));
    picked = opts.add === "base" ? read.filter((a) => !on.has(a.id)) : added;
  } else {
    const on = opts.granted ? new Set(accessState(def, opts.granted).filter((a) => a.write && a.on).map((a) => a.id)) : new Set<string>();
    picked = [...read, ...access.filter((a) => a.write && on.has(a.id)), ...added];
  }
  const out: string[] = [];
  const seen = new Set<string>();
  for (const s of [...(def.scopes ?? []), ...picked.flatMap((a) => a.scopes)]) {
    const k = normScope(s);
    if (!seen.has(k)) { seen.add(k); out.push(s); }
  }
  return out;
}

/**
 * The write capability a request needs, from the catalog rules (prechecks use only these). `reactive` (the provider
 * already refused for a scope reason): when no rule matches and the connection has exactly one write capability, any
 * write method maps to it. Never used for prechecks, because Dropbox/Linear/Notion use POST for reads.
 */
export function accessForRequest(def: AccessDefLike, method: string, host: string, path: string, opts: { reactive?: boolean } = {}): string | null {
  const m = method.toUpperCase();
  const writes = (def.access ?? []).filter((a) => a.write);
  for (const a of writes) {
    for (const r of a.rules ?? []) {
      if (!r.m.includes(m)) continue;
      if (r.h && r.h.toLowerCase() !== host.toLowerCase()) continue;
      if (new RegExp(r.p).test(path)) return a.id;
    }
  }
  if (opts.reactive && writes.length === 1 && WRITE_METHODS.has(m)) return writes[0]!.id;
  return null;
}

/** The capability that carries a provider-named scope (Slack `needed`, Dropbox `required_scope`). */
export function accessForScope(def: AccessDefLike, scope: string): string | null {
  const want = new Set(scope.split(/[\s,]+/).filter(Boolean).map(normScope));
  return (def.access ?? []).find((a) => a.scopes.some((s) => want.has(normScope(s))))?.id ?? null;
}
