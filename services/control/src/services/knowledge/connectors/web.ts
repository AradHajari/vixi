// Web: pages of the org's own public site (config.urls and/or a sitemap), crawled politely: robots.txt honoured per host
// (the VixiBot group, else *; longest match wins, Allow wins ties; Crawl-delay respected, capped at 10 s), one request
// in flight, an identifying user agent, conditional GETs (ETag / Last-Modified) so unchanged pages cost a 304. Only https
// URLs on verified org domains (or their subdomains) are fetched. Content is public, so it's org-visible.
// config: { urls?: string[], sitemapUrl?: string, maxPages?: number (default 200, max 1000) }.
import { createHash } from "node:crypto";
import { globMatch } from "../../../lib/glob";
import { webUrl } from "../../../lib/server-identity";
import { publicOnlyDispatcher } from "../../../lib/ssrf";
import { decodeEntities, htmlToText } from "../extract";
import { type Connector, ConnectorError, type ConnectorEnv, type SourceItem, strList } from "./types";

export const botUa = () => `VixiBot/1.0 (+${webUrl}/bot)`;
const DEFAULT_DELAY_MS = 500;
const MAX_DELAY_MS = 10_000;

interface Rule { allow: boolean; path: string }
interface Robots { rules: Rule[]; delayMs: number | null; disallowAll?: boolean }
interface PageState { etag?: string; lastModified?: string; hash: string }

export function normalizeUrl(raw: string): string | null {
  try {
    const u = new URL(raw);
    u.hash = "";
    u.hostname = u.hostname.toLowerCase();
    if (u.pathname !== "/" && u.pathname.endsWith("/")) u.pathname = u.pathname.replace(/\/+$/, "");
    return u.toString();
  } catch { return null; }
}

export function parseRobots(txt: string, agent = "vixibot"): Robots {
  const groups: Array<{ agents: string[]; rules: Rule[]; delay: number | null }> = [];
  let cur: (typeof groups)[number] | null = null;
  let lastWasAgent = false;
  for (const line of txt.split(/\r?\n/)) {
    const m = /^\s*([A-Za-z-]+)\s*:\s*(.*?)\s*(?:#.*)?$/.exec(line);
    if (!m) continue;
    const key = m[1]!.toLowerCase();
    const val = m[2]!;
    if (key === "user-agent") {
      if (!cur || !lastWasAgent) { cur = { agents: [], rules: [], delay: null }; groups.push(cur); }
      cur.agents.push(val.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (!cur) continue;
    if (key === "disallow" && val) cur.rules.push({ allow: false, path: val });
    else if (key === "allow" && val) cur.rules.push({ allow: true, path: val });
    else if (key === "crawl-delay" && Number.isFinite(Number(val))) cur.delay = Number(val) * 1000;
  }
  const g = groups.find((x) => x.agents.some((a) => a !== "*" && agent.includes(a))) ?? groups.find((x) => x.agents.includes("*"));
  return { rules: g?.rules ?? [], delayMs: g?.delay ?? null };
}

/** A robots.txt rule: `*` matches anything, a trailing `$` anchors the end, otherwise it is a prefix match. Not a RegExp (a crawled site's rule must not be able to backtrack catastrophically). */
const ruleMatches = (p: string, s: string) => (p.endsWith("$") ? globMatch(p.slice(0, -1), s) : globMatch(p, s, { prefix: true }));

export function robotsAllows(r: Robots, pathAndQuery: string): boolean {
  if (r.disallowAll) return false;
  let best: Rule | null = null;
  for (const rule of r.rules) {
    if (!ruleMatches(rule.path, pathAndQuery)) continue;
    if (!best || rule.path.length > best.path.length || (rule.path.length === best.path.length && rule.allow)) best = rule;
  }
  return !best || best.allow;
}

export function webConnector(env: ConnectorEnv, o: { sleep?: (ms: number) => Promise<void> } = {}): Connector {
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const maxPages = Math.min(1000, Math.max(1, Number(env.config.maxPages) || 200));
  const robotsCache = new Map<string, Robots>();
  const lastAt = new Map<string, number>();
  let chain: Promise<unknown> = Promise.resolve();

  const allowedHost = (url: string) => {
    try {
      const u = new URL(url);
      if (u.protocol !== "https:" || u.username || u.password || u.port) return false;
      const h = u.hostname.toLowerCase();
      return env.orgDomains.some((d) => h === d || h.endsWith(`.${d}`));
    } catch { return false; }
  };

  /** One request at a time; waits out the host's crawl delay first. */
  function polite(url: string, headers: Record<string, string>, delayMs: number): Promise<Response> {
    const run = async () => {
      const host = new URL(url).host;
      const prev = lastAt.get(host);
      if (prev !== undefined) {
        const wait = Math.min(MAX_DELAY_MS, delayMs) - (env.now() - prev);
        if (wait > 0) await sleep(wait);
      }
      // A verified domain can still point a name at an internal address.
      try { return await env.fetch(url, { headers: { "user-agent": botUa(), ...headers }, redirect: "manual", dispatcher: publicOnlyDispatcher() } as RequestInit); }
      finally { lastAt.set(host, env.now()); }
    };
    const p = chain.then(run, run);
    chain = p.catch(() => {});
    return p;
  }
  async function robots(url: string): Promise<Robots> {
    const u = new URL(url);
    if (!robotsCache.has(u.host)) {
      let r: Robots;
      try {
        const res = await polite(`https://${u.host}/robots.txt`, { accept: "text/plain" }, DEFAULT_DELAY_MS);
        if (res.ok) r = parseRobots(await res.text());
        else if (res.status >= 400 && res.status < 500) r = { rules: [], delayMs: null }; // no robots.txt: everything allowed
        else r = { rules: [], delayMs: null, disallowAll: true }; // unreachable: stay out (RFC 9309)
      } catch { r = { rules: [], delayMs: null, disallowAll: true }; }
      robotsCache.set(u.host, r);
    }
    return robotsCache.get(u.host)!;
  }
  async function may(url: string) {
    if (!allowedHost(url)) return false;
    const u = new URL(url);
    return robotsAllows(await robots(url), u.pathname + u.search);
  }
  /** Redirects are followed by hand (≤ 3 hops) and only to allowed, robots-permitted URLs: never off the org's site. */
  async function get(url: string, headers: Record<string, string> = {}) {
    let cur = url;
    for (let hop = 0; hop < 4; hop++) {
      const r = await robots(cur);
      const res = await polite(cur, headers, r.delayMs ?? DEFAULT_DELAY_MS);
      const loc = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
      if (!loc) return res;
      const next = new URL(loc, cur).toString();
      if (hop === 3 || !(await may(next))) throw new ConnectorError("redirected off the allowed site", 403);
      cur = next;
    }
    throw new ConnectorError("too many redirects", 508);
  }
  async function sitemap(url: string, out: Map<string, Date | null>, depth = 0) {
    if (depth > 2 || out.size >= maxPages || !(await may(url))) return;
    const res = await get(url, { accept: "application/xml,text/xml" });
    if (!res.ok) throw new ConnectorError(`sitemap returned ${res.status}`, res.status);
    const xml = await res.text();
    if (/<sitemapindex\b/i.test(xml)) {
      for (const m of xml.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/gi)) await sitemap(decodeEntities(m[1]!), out, depth + 1);
      return;
    }
    for (const m of xml.matchAll(/<url>([\s\S]*?)<\/url>/gi)) {
      const loc = /<loc>\s*([^<]+?)\s*<\/loc>/i.exec(m[1]!)?.[1];
      const n = loc ? normalizeUrl(decodeEntities(loc)) : null;
      if (!n || out.size >= maxPages) continue;
      const lm = /<lastmod>\s*([^<]+?)\s*<\/lastmod>/i.exec(m[1]!)?.[1];
      const d = lm ? new Date(lm) : null;
      out.set(n, d && !Number.isNaN(d.getTime()) ? d : null);
    }
  }
  const titleOf = (html: string) => decodeEntities(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]?.replace(/\s+/g, " ").trim() ?? "");

  return {
    provider: "web",
    async listChanges(cursor) {
      const prev = (cursor?.pages as Record<string, PageState> | undefined) ?? {};
      const pages: Record<string, PageState> = {};
      const want = new Map<string, Date | null>();
      for (const u of strList(env.config.urls)) { const n = normalizeUrl(u); if (n && want.size < maxPages) want.set(n, null); }
      if (typeof env.config.sitemapUrl === "string") await sitemap(env.config.sitemapUrl, want);
      const items: SourceItem[] = [];
      for (const [url, lastmod] of want) {
        if (!(await may(url))) continue; // off-domain or disallowed: never fetched (and dropped below if indexed before)
        const p = prev[url];
        const headers: Record<string, string> = { accept: "text/html,application/xhtml+xml,text/plain;q=0.8" };
        if (p?.etag) headers["if-none-match"] = p.etag;
        if (p?.lastModified) headers["if-modified-since"] = p.lastModified;
        let res: Response;
        try { res = await get(url, headers); } catch { if (p) pages[url] = p; continue; }
        if (res.status === 304) { if (p) pages[url] = p; continue; }
        if (res.status === 404 || res.status === 410) continue;
        if (!res.ok) { if (p) pages[url] = p; continue; } // transient: keep what we have
        const type = res.headers.get("content-type") ?? "text/html";
        if (!/text\/html|application\/xhtml|text\/plain/i.test(type)) continue;
        const body = await res.text();
        const hash = createHash("sha256").update(body).digest("hex");
        pages[url] = { hash, ...(res.headers.get("etag") ? { etag: res.headers.get("etag")! } : {}), ...(res.headers.get("last-modified") ? { lastModified: res.headers.get("last-modified")! } : {}) };
        if (p?.hash === hash) continue;
        const lm = res.headers.get("last-modified");
        const html = /text\/plain/i.test(type) ? null : body;
        items.push({
          externalId: url, title: (html ? titleOf(html) : "") || new URL(url).pathname, url, mime: "text/html",
          updatedAt: lastmod ?? (lm ? new Date(lm) : new Date(env.now())), meta: html ? { html } : { text: body },
        });
      }
      for (const url of Object.keys(prev)) if (!(url in pages)) items.push({ externalId: url, title: url, deleted: true });
      return { items, cursor: { pages }, more: false };
    },
    async fetch(doc) {
      let html = typeof doc.meta?.html === "string" ? doc.meta.html : null;
      if (html === null && typeof doc.meta?.text === "string") return { text: doc.meta.text };
      if (html === null) {
        const url = doc.url ?? doc.externalId;
        if (!(await may(url))) throw new ConnectorError("blocked by robots.txt or off-domain", 403);
        const res = await get(url, { accept: "text/html" });
        if (!res.ok) throw new ConnectorError(`page returned ${res.status}`, res.status);
        html = await res.text();
      }
      const title = titleOf(html);
      return { text: htmlToText(html), ...(title ? { title } : {}) };
    },
    async acl() { return { publicInOrg: true, users: [], groups: [] }; },
    async recheck() { return true; },
  };
}
