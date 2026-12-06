/**
 * Model spend per user, from LiteLLM's key list (master key; LiteLLM v1.110 `/key/list` with
 * `return_full_object`). Each user has one virtual key whose `user_id` is the Vixi user id
 * (src/lib/model-keys.ts): `spend` is the spend since the key's daily budget last reset (today, UTC),
 * `total_spend` the key's lifetime spend.
 */

export interface KeySpend {
  userId: string;
  alias: string | null;
  spendToday: number;
  spendTotal: number;
  budget: number | null;
  resetsAt: string | null;
  lastActive: string | null;
  models: string[];
}

interface RawKey {
  user_id?: string | null;
  key_alias?: string | null;
  spend?: number | null;
  total_spend?: number | null;
  max_budget?: number | null;
  budget_reset_at?: string | null;
  last_active?: string | null;
  models?: string[] | null;
}

const PAGE = 100;
const MAX_PAGES = 50;

function toKeySpend(userId: string, k: RawKey): KeySpend {
  return {
    userId,
    alias: k.key_alias ?? null,
    spendToday: Number(k.spend ?? 0),
    spendTotal: Number(k.total_spend ?? k.spend ?? 0),
    budget: k.max_budget ?? null,
    resetsAt: k.budget_reset_at ?? null,
    lastActive: k.last_active ?? null,
    models: k.models ?? [],
  };
}

export async function listKeySpend(opts: { baseUrl?: string; masterKey?: string; fetchImpl?: typeof fetch } = {}): Promise<KeySpend[]> {
  const base = opts.baseUrl ?? process.env.LITELLM_URL ?? "http://litellm:4000";
  const master = opts.masterKey ?? process.env.LITELLM_MASTER_KEY ?? "";
  const doFetch = opts.fetchImpl ?? fetch;
  const out: KeySpend[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const url = new URL("/key/list", base);
    url.searchParams.set("return_full_object", "true");
    url.searchParams.set("size", String(PAGE));
    url.searchParams.set("page", String(page));
    const res = await doFetch(url, { headers: { authorization: `Bearer ${master}` }, signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`LiteLLM /key/list answered ${res.status}`);
    const body = (await res.json()) as { keys?: RawKey[]; total_pages?: number };
    for (const k of body.keys ?? []) {
      if (k.user_id) out.push(toKeySpend(k.user_id, k));
    }
    if (page >= (body.total_pages ?? 1)) break;
  }
  return out;
}

export function formatUsd(n: number): string {
  if (n > 0 && n < 0.01) return "<$0.01";
  return `$${n.toFixed(2)}`;
}
