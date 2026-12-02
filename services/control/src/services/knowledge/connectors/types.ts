// Common connector interface (E1.2). Connector HTTP always goes through `env.fetch` (tests replay recorded fixtures).
import type { ClassificationLevel, SourceProvider } from "@hermes/protocol";
import type { SourceAcl } from "../acl";
import type { BlobStore } from "../blobs";

export interface SourceItem {
  externalId: string;
  title: string;
  url?: string | null;
  mime?: string | null;
  ownerEmail?: string | null;
  authorEmails?: string[];
  updatedAt?: Date | null;
  classification?: ClassificationLevel | null;
  deleted?: boolean;
  /** Connector-private details (blob key, channel id, …). */
  meta?: Record<string, unknown>;
}

export interface Changes {
  items: SourceItem[];
  /** Persisted as sources.sync_cursor after each page (resumable). */
  cursor: Record<string, unknown> | null;
  more: boolean;
}

export interface Connector {
  readonly provider: SourceProvider;
  /** Changed (or, without a cursor, all) items in scope, one page at a time. Deleted / out-of-scope items have deleted=true. */
  listChanges(cursor: Record<string, unknown> | null): Promise<Changes>;
  /** Text content (markdown-ish, `#` headings kept). */
  fetch(doc: SourceItem): Promise<{ text: string; title?: string }>;
  /** The source's ACL for the item, as source identities. */
  acl(doc: SourceItem): Promise<SourceAcl>;
  /**
   * Live re-check for confidential+ content: can this person open the item in the source right now?
   * null = the provider can't be checked live (the caller falls back to sync age < 15 min).
   */
  recheck(doc: SourceItem, userEmail: string, groupKeys: string[]): Promise<boolean | null>;
  /** Shares the item with `email` in the source (approved access requests). Returns false when it couldn't. */
  applyShare?(doc: SourceItem, email: string): Promise<boolean>;
  /** ACLs that cover many items at once (Slack channel members, Notion workspace): applied to every doc whose external id starts with `prefix`. */
  bulkAcl?(): Promise<Array<{ prefix: string; acl: SourceAcl }>>;
  /**
   * Registers (or renews) a provider webhook that points at `url` and is signed with `secret` (E1.2 webhooks). Returns
   * state to keep in sources.webhook (ids to renew or remove it), or null when the provider has no API for it (the admin
   * pastes the URL + secret, or polling stays the only path).
   */
  watch?(o: { url: string; secret: string }): Promise<Record<string, unknown> | null>;
  /** True when the item is gone from the source (asked before a webhook's delete is applied). */
  gone?(externalId: string): Promise<boolean>;
}

export interface ConnectorEnv {
  fetch: typeof fetch;
  /** OAuth / bot token from the org connection (system agent vault) or the creator's own connection. */
  token(): Promise<string>;
  config: Record<string, unknown>;
  source: { id: string; orgId: string; spaceId: string };
  /** Verified org domains (Drive "domain" permissions count as org-visible only for these). */
  orgDomains: string[];
  blobs: BlobStore;
  /** Uploads: the space audience. */
  spaceAudience(): Promise<SourceAcl>;
  now(): number;
}

/** Plain-text fetch helper (bearer auth unless `auth: false`), for raw files and HTML. */
export async function getText(env: ConnectorEnv, url: string, o: { auth?: boolean; accept?: string } = {}): Promise<string> {
  const headers: Record<string, string> = { accept: o.accept ?? "*/*" };
  if (o.auth !== false) headers.authorization = `Bearer ${await env.token()}`;
  const res = await env.fetch(url, { headers });
  if (!res.ok) throw new ConnectorError(`${new URL(url).hostname} returned ${res.status}`, res.status);
  return res.text();
}

export const strList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

export class ConnectorError extends Error {
  constructor(message: string, public status?: number) { super(message); }
}

/** JSON fetch helper with bearer auth; throws ConnectorError with the status on failure. */
export async function getJson<T>(env: ConnectorEnv, url: string, init: RequestInit = {}): Promise<T> {
  const token = await env.token();
  const res = await env.fetch(url, {
    ...init,
    headers: { accept: "application/json", authorization: `Bearer ${token}`, ...(init.body ? { "content-type": "application/json" } : {}), ...(init.headers as Record<string, string> | undefined) },
  });
  if (!res.ok) throw new ConnectorError(`${new URL(url).hostname} returned ${res.status}`, res.status);
  return (await res.json()) as T;
}
