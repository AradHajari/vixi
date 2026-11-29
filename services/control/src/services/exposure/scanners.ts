// Exposure scanners (E1.7), one per provider. Each reads the source with the connector's own token and returns draft
// findings with a fix plan; the service (index.ts) stores them, de-duplicated by fingerprint, and runs the plan when an
// admin clicks Fix. Scanners never change anything in the source.
import type { Connector, ConnectorEnv, SourceItem } from "../knowledge/connectors/types";
import { ConnectorError, getJson, strList } from "../knowledge/connectors/types";
import { DRIVE_API, type DrivePermission } from "../knowledge/connectors/drive";
import { notionTitle, NOTION_API } from "../knowledge/connectors/notion";
import { SLACK_API } from "../knowledge/connectors/slack";
import { githubRaw, githubRepos, githubTree } from "../knowledge/connectors/github";
import { categoriesOf, type Category, describeHits, detect, type Hit, type Severity, severityFor } from "./detectors";

export type ExposureKind = "link_public" | "anyone_in_org" | "external_guest" | "secret_in_channel" | "everyone_group" | "stale_share";

export type FixPlan =
  | { type: "drive.remove_permissions"; fileId: string; match: Array<{ type: string; emailAddress?: string; domain?: string }> }
  | { type: "slack.delete_message"; channel: string; ts: string; user?: string | null; channelName: string }
  | { type: "notify_owner"; email: string | null; subject: string; text: string; slackUser?: string | null };

export interface DraftFinding {
  fingerprint: string;
  kind: ExposureKind;
  severity: Severity;
  /** Source item id; linked to documents.id when the source has it indexed. */
  externalId?: string | null;
  detail: {
    resource: string; location: string; description: string; fix: string; owner?: string; ownerEmail?: string | null; url?: string | null;
    categories?: Category[]; [k: string]: unknown;
  };
  plan: FixPlan;
}

export interface ScanEnv {
  env: ConnectorEnv;
  connector: Connector | null;
  /** Indexed text when the source has the item, else fetched through the connector ("" on failure). */
  textOf(item: SourceItem): Promise<string>;
  /** Org email domains: verified domains, else the members' work domains. */
  internalDomains: string[];
  now: number;
  /** Org member emails → display names (owners in the report). */
  names: Map<string, string>;
}

export const STALE_DAYS = 180;
const MAX_FILES = 5000;
const DAY = 86_400_000;
const domainOf = (email?: string | null) => (email ?? "").toLowerCase().split("@")[1] ?? "";
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

// ---------------------------------------------------------------- Drive
interface DriveFile {
  id: string; name: string; mimeType: string; modifiedTime?: string; webViewLink?: string; parents?: string[]; trashed?: boolean;
  owners?: Array<{ emailAddress?: string; displayName?: string }>; permissions?: Array<DrivePermission & { id?: string }>;
}
const FOLDER = "application/vnd.google-apps.folder";
const FIELDS = "id,name,mimeType,modifiedTime,webViewLink,parents,trashed,owners(emailAddress,displayName),permissions(id,type,role,emailAddress,domain,deleted)";
const ALL = "supportsAllDrives=true&includeItemsFromAllDrives=true";
const EVERYONE = /^(?:all|everyone|all-?staff|allhands|all-hands|company|staff|employees|team)$/i;

async function driveFiles(env: ConnectorEnv): Promise<DriveFile[]> {
  const out: DriveFile[] = [];
  const list = async (q: string) => {
    let token: string | undefined;
    for (let i = 0; i < 100 && out.length < MAX_FILES; i++) {
      const page = await getJson<{ files?: DriveFile[]; nextPageToken?: string }>(env,
        `${DRIVE_API}/files?q=${encodeURIComponent(q)}&pageSize=1000&${ALL}&fields=nextPageToken,files(${FIELDS})${token ? `&pageToken=${encodeURIComponent(token)}` : ""}`);
      out.push(...(page.files ?? []));
      token = page.nextPageToken;
      if (!token) break;
    }
  };
  if (env.config.allDrive === true) { await list("trashed=false"); return out; }
  const queue = [...strList(env.config.folderIds)];
  const seen = new Set(queue);
  for (const id of strList(env.config.fileIds)) {
    try { out.push(await getJson<DriveFile>(env, `${DRIVE_API}/files/${encodeURIComponent(id)}?supportsAllDrives=true&fields=${FIELDS}`)); }
    catch (e) { if ((e as ConnectorError).status !== 404) throw e; }
  }
  for (const id of [...queue]) {
    try { out.push(await getJson<DriveFile>(env, `${DRIVE_API}/files/${encodeURIComponent(id)}?supportsAllDrives=true&fields=${FIELDS}`)); }
    catch (e) { if ((e as ConnectorError).status !== 404) throw e; }
  }
  while (queue.length && out.length < MAX_FILES) {
    const folder = queue.shift()!;
    const before = out.length;
    await list(`'${folder.replace(/'/g, "")}' in parents and trashed=false`);
    for (const f of out.slice(before)) if (f.mimeType === FOLDER && !seen.has(f.id)) { seen.add(f.id); queue.push(f.id); }
  }
  const unique = new Map(out.map((f) => [f.id, f]));
  return [...unique.values()].filter((f) => !f.trashed);
}

export async function scanDrive(s: ScanEnv): Promise<DraftFinding[]> {
  const files = await driveFiles(s.env);
  const out: DraftFinding[] = [];
  const internal = (email?: string, domain?: string) => s.internalDomains.includes((domain ?? domainOf(email)).toLowerCase());
  for (const f of files) {
    let perms = f.permissions;
    if (!perms) {
      perms = (await getJson<{ permissions?: Array<DrivePermission & { id?: string }> }>(s.env,
        `${DRIVE_API}/files/${encodeURIComponent(f.id)}/permissions?supportsAllDrives=true&fields=permissions(id,type,role,emailAddress,domain,deleted)`).catch(() => ({ permissions: [] }))).permissions ?? [];
    }
    perms = perms.filter((p) => !p.deleted);
    const isFolder = f.mimeType === FOLDER;
    const ownerEmail = f.owners?.[0]?.emailAddress?.toLowerCase() ?? null;
    const owner = ownerEmail ? s.names.get(ownerEmail) ?? f.owners?.[0]?.displayName ?? ownerEmail : undefined;
    const anyone = perms.filter((p) => p.type === "anyone");
    const orgWide = perms.filter((p) => p.type === "domain" && internal(undefined, p.domain));
    const everyone = perms.filter((p) => p.type === "group" && !!p.emailAddress && internal(p.emailAddress) && EVERYONE.test(p.emailAddress.split("@")[0]!));
    const external = perms.filter((p) => (p.type === "user" || p.type === "group") && !!p.emailAddress && !internal(p.emailAddress) && p.role !== "owner");
    const externalDomains = perms.filter((p) => p.type === "domain" && !internal(undefined, p.domain));
    const shared = anyone.length + orgWide.length + everyone.length + external.length + externalDomains.length;
    if (!shared) continue;
    const item: SourceItem = { externalId: f.id, title: f.name, mime: f.mimeType, url: f.webViewLink ?? null, ownerEmail, updatedAt: f.modifiedTime ? new Date(f.modifiedTime) : null };
    const hits: Hit[] = isFolder ? [] : detect(await s.textOf(item));
    const cats = categoriesOf(hits);
    const what = hits.length ? `It contains ${describeHits(hits)}.` : "";
    const location = `Drive${f.parents?.length ? "" : " › My Drive"}`;
    const base = { resource: f.name, location, owner, ownerEmail, url: f.webViewLink ?? `https://drive.google.com/open?id=${f.id}`, categories: cats };
    const old = !!f.modifiedTime && s.now - Date.parse(f.modifiedTime) > STALE_DAYS * DAY;
    const covered = new Set<DrivePermission>();
    const push = (kind: ExposureKind, severity: Severity | null, ps: DrivePermission[], description: string, fix: string) => {
      if (!severity || !ps.length) return;
      ps.forEach((p) => covered.add(p));
      out.push({
        fingerprint: `drive:${f.id}:${kind}`, kind, severity, externalId: f.id, detail: { ...base, description, fix },
        plan: { type: "drive.remove_permissions", fileId: f.id, match: ps.map((p) => ({ type: p.type, ...(p.emailAddress ? { emailAddress: p.emailAddress.toLowerCase() } : {}), ...(p.domain ? { domain: p.domain.toLowerCase() } : {}) })) },
      });
    };
    const kindWord = isFolder ? "folder" : "file";
    push("link_public", severityFor("public", cats), [...anyone, ...externalDomains],
      `Anyone with the link can open this ${kindWord}${externalDomains.length ? ` (also shared with ${externalDomains.map((p) => p.domain).join(", ")})` : ""}. ${what}`.trim(),
      "Turn off link sharing");
    push("everyone_group", severityFor("everyone_group", cats), everyone,
      `Shared with the ${everyone.map((p) => `"${p.emailAddress}"`).join(", ")} group. ${what}`.trim(), "Remove the company-wide group");
    push("anyone_in_org", severityFor("org", cats), orgWide, `Anyone at ${orgWide.map((p) => p.domain).join(", ")} can find and open it. ${what}`.trim(), "Limit to the people who need it");
    if (external.length && (isFolder || cats.length)) {
      const canEdit = external.some((p) => ["writer", "fileOrganizer", "organizer"].includes(p.role));
      const who = external.map((p) => p.emailAddress!.toLowerCase());
      push("external_guest", severityFor("external", cats, { canEdit }), external,
        `${plural(who.length, "outside guest")} ${who.length === 1 ? "has" : "have"} ${canEdit ? "edit" : "view"} access${isFolder ? " to everything in this folder" : ""}: ${who.slice(0, 3).join(", ")}${who.length > 3 ? ` and ${who.length - 3} more` : ""}. ${what}`.trim(),
        "Remove the outside guests");
    }
    // Stale: link or outside shares nobody has touched in 180+ days (Drive has no share date; last change is the proxy).
    const leftover = [...anyone, ...externalDomains, ...external].filter((p) => !covered.has(p));
    if (old && leftover.length) {
      const days = Math.floor((s.now - Date.parse(f.modifiedTime!)) / DAY);
      push("stale_share", severityFor("stale", cats), leftover,
        `Shared ${leftover.some((p) => p.type === "anyone") ? "by link" : `with ${leftover.filter((p) => p.emailAddress).map((p) => p.emailAddress).slice(0, 3).join(", ") || "another domain"}`} and untouched for ${days} days. ${what}`.trim(),
        "Remove the old share");
    }
  }
  return out;
}

export async function fixDrive(env: ConnectorEnv, plan: Extract<FixPlan, { type: "drive.remove_permissions" }>) {
  const perms = (await getJson<{ permissions?: Array<DrivePermission & { id?: string }> }>(env,
    `${DRIVE_API}/files/${encodeURIComponent(plan.fileId)}/permissions?supportsAllDrives=true&fields=permissions(id,type,role,emailAddress,domain,deleted)`)
    .catch((e: ConnectorError) => { if (e.status === 404) return { permissions: [] }; throw e; })).permissions ?? [];
  const hit = perms.filter((p) => !p.deleted && p.role !== "owner" && plan.match.some((m) => m.type === p.type
    && (!m.emailAddress || m.emailAddress === p.emailAddress?.toLowerCase()) && (!m.domain || m.domain === p.domain?.toLowerCase())));
  const token = await env.token();
  let removed = 0;
  for (const p of hit) {
    if (!p.id) continue;
    const res = await env.fetch(`${DRIVE_API}/files/${encodeURIComponent(plan.fileId)}/permissions/${encodeURIComponent(p.id)}?supportsAllDrives=true`, {
      method: "DELETE", headers: { authorization: `Bearer ${token}` },
    });
    if (res.ok || res.status === 404) removed++;
    else throw new ConnectorError(`Drive refused to remove the share (${res.status})`, res.status);
  }
  return { action: removed ? "removed_share" : "already_removed", removed };
}

// ---------------------------------------------------------------- Slack
interface SlackChannel { id: string; name?: string; is_private?: boolean; is_ext_shared?: boolean; is_shared?: boolean; is_archived?: boolean; creator?: string; num_members?: number }
async function slackApi<T>(env: ConnectorEnv, method: string, params: Record<string, string | number | undefined>, post = false): Promise<T> {
  const token = await env.token();
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined) q.set(k, String(v));
  const res = post
    ? await env.fetch(`${SLACK_API}/${method}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json; charset=utf-8" }, body: JSON.stringify(params) })
    : await env.fetch(`${SLACK_API}/${method}?${q}`, { headers: { authorization: `Bearer ${token}` } });
  if (!res.ok) throw new ConnectorError(`Slack ${method} returned ${res.status}`, res.status);
  const body = (await res.json()) as T & { ok: boolean; error?: string };
  if (!body.ok) throw new ConnectorError(`Slack ${method}: ${body.error ?? "error"}`, 400);
  return body;
}

export async function scanSlack(s: ScanEnv): Promise<DraftFinding[]> {
  const env = s.env;
  let channels: SlackChannel[] = [];
  const ids = strList(env.config.channelIds);
  if (env.config.allChannels === true || !ids.length) {
    let cursor: string | undefined;
    for (let i = 0; i < 20; i++) {
      const r = await slackApi<{ channels: SlackChannel[]; response_metadata?: { next_cursor?: string } }>(env, "conversations.list", { types: "public_channel,private_channel", exclude_archived: "true", limit: 200, cursor });
      channels.push(...r.channels);
      cursor = r.response_metadata?.next_cursor || undefined;
      if (!cursor) break;
    }
  } else {
    for (const id of ids) channels.push((await slackApi<{ channel: SlackChannel }>(env, "conversations.info", { channel: id })).channel);
  }
  channels = channels.filter((c) => !c.is_archived);
  const users = new Map<string, { email: string | null; name: string; external: boolean }>();
  let cursor: string | undefined;
  for (let i = 0; i < 50; i++) {
    const r = await slackApi<{ members: Array<{ id: string; name?: string; real_name?: string; is_stranger?: boolean; profile?: { email?: string; real_name?: string } }>; response_metadata?: { next_cursor?: string } }>(env, "users.list", { limit: 200, cursor });
    for (const m of r.members) users.set(m.id, { email: m.profile?.email?.toLowerCase() ?? null, name: m.profile?.real_name || m.real_name || m.name || m.id, external: !!m.is_stranger });
    cursor = r.response_metadata?.next_cursor || undefined;
    if (!cursor) break;
  }
  const out: DraftFinding[] = [];
  const oldest = String((s.now - 365 * DAY) / 1000);
  for (const ch of channels) {
    const name = `#${ch.name ?? ch.id}`;
    const ext = !!ch.is_ext_shared;
    const creator = ch.creator ? users.get(ch.creator) : undefined;
    if (ext) {
      out.push({
        fingerprint: `slack:${ch.id}:external`, kind: "external_guest", severity: severityFor("ext_channel", [])!, externalId: null,
        detail: { resource: name, location: `Slack › ${name} (${ch.is_private ? "private" : "public"}, Slack Connect)`, description: `This channel is shared with another organization through Slack Connect${ch.num_members ? `; ${plural(ch.num_members, "member")} can read it` : ""}. Check that every outside member still needs access.`, fix: "Ask the channel owner to review outside members", owner: creator?.name, ownerEmail: creator?.email ?? null, url: `https://slack.com/app_redirect?channel=${ch.id}` },
        plan: { type: "notify_owner", email: creator?.email ?? null, slackUser: ch.creator ?? null, subject: `Review outside members in ${name}`, text: `${name} is shared with another organization through Slack Connect. Please check that every outside member still needs access, and remove the ones who don't.` },
      });
    }
    if (ch.is_private) continue;
    let mc: string | undefined;
    for (let i = 0; i < 20; i++) {
      const r = await slackApi<{ messages: Array<{ ts: string; user?: string; text?: string; subtype?: string }>; response_metadata?: { next_cursor?: string } }>(env, "conversations.history", { channel: ch.id, oldest, limit: 200, cursor: mc });
      for (const m of r.messages) {
        const hits = detect(m.text ?? "", ["secret"]);
        if (!hits.length) continue;
        const poster = m.user ? users.get(m.user) : undefined;
        const when = new Date(Number(m.ts) * 1000);
        out.push({
          fingerprint: `slack:${ch.id}:${m.ts}`, kind: "secret_in_channel", severity: severityFor("public_channel", ["secret"], { extShared: ext })!, externalId: `${ch.id}:${when.toISOString().slice(0, 10)}`,
          detail: {
            resource: `${hits[0]!.label.replace(/^an? /, "").replace(/^./, (c) => c.toUpperCase())} in ${name}`, location: `Slack › ${name} (public${ext ? ", Slack Connect" : ""})`,
            description: `A message from ${when.toISOString().slice(0, 10)} contains ${describeHits(hits)}. ${ch.num_members ? `${ch.num_members} ${ch.num_members === 1 ? "person" : "people"} can read it.` : "Everyone in the workspace can read it."}`,
            fix: "Delete the message and ask the poster to rotate the key", owner: poster?.name, ownerEmail: poster?.email ?? null, url: `https://slack.com/archives/${ch.id}/p${m.ts.replace(".", "")}`, categories: ["secret"],
          },
          plan: { type: "slack.delete_message", channel: ch.id, ts: m.ts, user: m.user ?? null, channelName: name },
        });
      }
      mc = r.response_metadata?.next_cursor || undefined;
      if (!mc) break;
    }
  }
  return out;
}

export async function fixSlack(env: ConnectorEnv, plan: Extract<FixPlan, { type: "slack.delete_message" }>) {
  try {
    await slackApi(env, "chat.delete", { channel: plan.channel, ts: plan.ts }, true);
    return { action: "deleted_message" };
  } catch (e) {
    if (/message_not_found/.test(String((e as Error).message))) return { action: "already_removed" };
    // Bots can only delete their own messages unless installed with admin rights: tell the poster instead.
    if (!plan.user) throw e;
    await slackApi(env, "chat.postMessage", { channel: plan.user, text: `Heads up from Vixi AI: a message you posted in ${plan.channelName} contains a secret. Please delete it (https://slack.com/archives/${plan.channel}/p${plan.ts.replace(".", "")}) and rotate the key.` }, true);
    return { action: "notified_poster", reason: String((e as Error).message).slice(0, 120) };
  }
}

export async function notifySlackUser(env: ConnectorEnv, user: string, text: string) {
  await slackApi(env, "chat.postMessage", { channel: user, text }, true);
}

// ---------------------------------------------------------------- Notion
interface NotionPage { object: string; id: string; url?: string; public_url?: string | null; archived?: boolean; in_trash?: boolean; created_by?: { id: string }; last_edited_time?: string; properties?: Record<string, { type: string; title?: Array<{ plain_text?: string }> }> }

export async function scanNotion(s: ScanEnv): Promise<DraftFinding[]> {
  const call = async <T>(path: string, body?: unknown) => getJson<T>(s.env, `${NOTION_API}${path}`, { method: body ? "POST" : "GET", headers: { "notion-version": "2022-06-28" }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const people = new Map<string, { email: string | null; name: string }>();
  let uc: string | undefined;
  for (let i = 0; i < 50; i++) {
    const r = await call<{ results: Array<{ id: string; type: string; name?: string; person?: { email?: string } }>; has_more?: boolean; next_cursor?: string | null }>(`/users?page_size=100${uc ? `&start_cursor=${encodeURIComponent(uc)}` : ""}`);
    for (const u of r.results) if (u.type === "person") people.set(u.id, { email: u.person?.email?.toLowerCase() ?? null, name: u.name ?? u.person?.email ?? u.id });
    if (!r.has_more || !r.next_cursor) break;
    uc = r.next_cursor;
  }
  const out: DraftFinding[] = [];
  let start: string | undefined;
  for (let i = 0; i < 100; i++) {
    const r = await call<{ results: NotionPage[]; has_more?: boolean; next_cursor?: string | null }>("/search", { filter: { property: "object", value: "page" }, page_size: 100, ...(start ? { start_cursor: start } : {}) });
    for (const p of r.results) {
      if (p.object !== "page" || p.archived || p.in_trash || !p.public_url) continue;
      const id = p.id.replace(/-/g, "").toLowerCase();
      const title = notionTitle(p as Parameters<typeof notionTitle>[0]);
      const hits = detect(await s.textOf({ externalId: id, title, mime: "text/x-notion" }));
      const cats = categoriesOf(hits);
      const who = p.created_by ? people.get(p.created_by.id) : undefined;
      out.push({
        fingerprint: `notion:${id}:published`, kind: "link_public", severity: severityFor("published", cats)!, externalId: id,
        detail: {
          resource: title, location: "Notion", description: `Published to the web: anyone with ${p.public_url} can read it.${hits.length ? ` It contains ${describeHits(hits)}.` : ""}`,
          fix: "Ask the owner to unpublish it", owner: who?.name, ownerEmail: who?.email ?? null, url: p.url ?? p.public_url, categories: cats,
        },
        plan: { type: "notify_owner", email: who?.email ?? null, subject: `"${title}" is published to the web`, text: `The Notion page "${title}" is published to the web, so anyone with the link can read it${hits.length ? `, and it contains ${describeHits(hits)}` : ""}. If that isn't intended, open it in Notion, choose Share › Publish and turn off "Publish to web".` },
      });
    }
    if (!r.has_more || !r.next_cursor) break;
    start = r.next_cursor;
  }
  return out;
}

// ---------------------------------------------------------------- GitHub
const CODEY = /(?:^|\/)(?:\.env(?:\.[\w.-]+)?|[^/]+\.(?:env|pem|key|p12|json|ya?ml|toml|ini|cfg|conf|properties|tf|tfvars|sh|py|js|mjs|cjs|ts|rb|go|java|kt|php|cs|xml|md|txt)|Dockerfile|docker-compose[\w.-]*)$/i;
const SKIP = /(?:^|\/)(?:node_modules|vendor|dist|build|\.git|__pycache__|third_party)\//;

export async function scanGithub(s: ScanEnv): Promise<DraftFinding[]> {
  const out: DraftFinding[] = [];
  for (const repo of await githubRepos(s.env)) {
    if (repo.private) continue;
    const files = (await githubTree(s.env, repo.full_name, repo.default_branch)).filter((f) => f.type === "blob" && (f.size ?? 0) < 150_000 && CODEY.test(f.path) && !SKIP.test(f.path)).slice(0, 400);
    for (const f of files) {
      const text = await githubRaw(s.env, repo.full_name, f.path, repo.default_branch).catch(() => "");
      const hits = detect(text, ["secret"]);
      if (!hits.length) continue;
      out.push({
        fingerprint: `github:${repo.full_name}:${f.path}`, kind: "secret_in_channel", severity: severityFor("public", ["secret"])!, externalId: `repo:${repo.full_name}:file:${f.path}`,
        detail: {
          resource: `${hits[0]!.label.replace(/^an? /, "").replace(/^./, (c) => c.toUpperCase())} in ${repo.full_name}`, location: `GitHub › ${repo.full_name} (public) › ${f.path}`,
          description: `${f.path} in a public repository contains ${describeHits(hits)}. Anyone on the internet can read it, and it stays in the git history.`,
          fix: "Ask the repo owner to rotate the key", owner: repo.owner.login, url: `https://github.com/${repo.full_name}/blob/${repo.default_branch}/${f.path}`, categories: ["secret"],
        },
        plan: { type: "notify_owner", email: null, subject: `A secret is public in ${repo.full_name}`, text: `${f.path} in the public repository ${repo.full_name} contains ${describeHits(hits)}. Rotate the key first (removing the file doesn't remove it from the git history), then delete it from the repository.` },
      });
    }
  }
  return out;
}

export const SCANNERS: Record<string, (s: ScanEnv) => Promise<DraftFinding[]>> = { drive: scanDrive, slack: scanSlack, notion: scanNotion, github: scanGithub };
