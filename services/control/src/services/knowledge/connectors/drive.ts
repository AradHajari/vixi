// Google Drive: initial crawl of the configured folders (recursively) and files, then the changes API.
// Permissions map to the ACL: user → email, group → group email, domain (a verified org domain) or anyone → org-visible.
// Live re-check reads the file's permissions at query time. config: { folderIds?: string[], fileIds?: string[] }.
import { googleDisabledMessage, googleDisabledService } from "../../google-errors";
import type { SourceAcl } from "../acl";
import { csvToText, extractText, htmlToText, MAX_EXTRACT_BYTES } from "../extract";
import { type Changes, type Connector, ConnectorError, type ConnectorEnv, getJson, type SourceItem } from "./types";

export const DRIVE_API = "https://www.googleapis.com/drive/v3";
const FILE_FIELDS = "id,name,mimeType,trashed,parents,modifiedTime,webViewLink,owners(emailAddress),permissions(type,role,emailAddress,domain,deleted)";
const FOLDER = "application/vnd.google-apps.folder";
const ALL = "supportsAllDrives=true&includeItemsFromAllDrives=true";

interface DriveFile {
  id: string; name: string; mimeType: string; trashed?: boolean; parents?: string[]; modifiedTime?: string; webViewLink?: string;
  owners?: Array<{ emailAddress?: string }>; permissions?: DrivePermission[];
}
export interface DrivePermission { id?: string; type: "user" | "group" | "domain" | "anyone"; role: string; emailAddress?: string; domain?: string; deleted?: boolean }
interface DriveCursor { pageToken: string; folders: string[]; crawl?: { queue: string[]; pageToken?: string | null; files: string[] } }

export function drivePermissionsToAcl(perms: DrivePermission[], orgDomains: string[]): SourceAcl {
  const acl: SourceAcl = { publicInOrg: false, users: [], groups: [] };
  for (const p of perms) {
    if (p.deleted) continue;
    if (p.type === "user" && p.emailAddress) acl.users.push(p.emailAddress.toLowerCase());
    else if (p.type === "group" && p.emailAddress) acl.groups.push(p.emailAddress.toLowerCase());
    else if (p.type === "domain" && p.domain && orgDomains.includes(p.domain.toLowerCase())) acl.publicInOrg = true;
    else if (p.type === "anyone") acl.publicInOrg = true;
  }
  return acl;
}

export function driveConnector(env: ConnectorEnv): Connector {
  const folderIds = ((env.config.folderIds as string[] | undefined) ?? []).filter((x) => typeof x === "string");
  const fileIds = ((env.config.fileIds as string[] | undefined) ?? []).filter((x) => typeof x === "string");
  const toItem = (f: DriveFile): SourceItem => ({
    externalId: f.id, title: f.name, url: f.webViewLink ?? `https://drive.google.com/file/d/${f.id}/view`, mime: f.mimeType,
    ownerEmail: f.owners?.[0]?.emailAddress?.toLowerCase() ?? null, updatedAt: f.modifiedTime ? new Date(f.modifiedTime) : null,
    meta: { mimeType: f.mimeType, ...(f.permissions ? { permissions: f.permissions } : {}) },
  });
  const permissions = async (id: string) =>
    (await getJson<{ permissions?: DrivePermission[] }>(env, `${DRIVE_API}/files/${encodeURIComponent(id)}/permissions?supportsAllDrives=true&fields=permissions(type,role,emailAddress,domain,deleted)`)).permissions ?? [];

  async function crawl(c: DriveCursor): Promise<Changes> {
    const items: SourceItem[] = [];
    const crawlState = c.crawl!;
    for (const id of crawlState.files.splice(0)) {
      try { items.push(toItem(await getJson<DriveFile>(env, `${DRIVE_API}/files/${encodeURIComponent(id)}?supportsAllDrives=true&fields=${FILE_FIELDS}`))); }
      catch (e) { if ((e as ConnectorError).status !== 404) throw e; items.push({ externalId: id, title: id, deleted: true }); }
    }
    const folder = crawlState.queue[0];
    if (folder) {
      const q = encodeURIComponent(`'${folder.replace(/'/g, "")}' in parents and trashed=false`);
      const page = await getJson<{ files?: DriveFile[]; nextPageToken?: string }>(env,
        `${DRIVE_API}/files?q=${q}&pageSize=100&${ALL}&fields=nextPageToken,files(${FILE_FIELDS})${crawlState.pageToken ? `&pageToken=${encodeURIComponent(crawlState.pageToken)}` : ""}`);
      for (const f of page.files ?? []) {
        if (f.mimeType === FOLDER) { if (!c.folders.includes(f.id)) { c.folders.push(f.id); crawlState.queue.push(f.id); } }
        else items.push(toItem(f));
      }
      if (page.nextPageToken) crawlState.pageToken = page.nextPageToken;
      else { crawlState.queue.shift(); crawlState.pageToken = null; }
    }
    const more = crawlState.queue.length > 0;
    if (!more) delete c.crawl;
    return { items, cursor: c as unknown as Record<string, unknown>, more };
  }

  return {
    provider: "drive",
    async listChanges(cursor) {
      let c = cursor as unknown as DriveCursor | null;
      if (!c?.pageToken) {
        const start = await getJson<{ startPageToken: string }>(env, `${DRIVE_API}/changes/startPageToken?supportsAllDrives=true`);
        c = { pageToken: start.startPageToken, folders: [...folderIds], crawl: { queue: [...folderIds], files: [...fileIds] } };
      }
      if (c.crawl) return crawl(c);
      const page = await getJson<{ changes?: Array<{ fileId: string; removed?: boolean; file?: DriveFile }>; nextPageToken?: string; newStartPageToken?: string }>(env,
        `${DRIVE_API}/changes?pageToken=${encodeURIComponent(c.pageToken)}&pageSize=100&${ALL}&fields=nextPageToken,newStartPageToken,changes(fileId,removed,file(${FILE_FIELDS}))`);
      const items: SourceItem[] = [];
      for (const ch of page.changes ?? []) {
        const f = ch.file;
        if (ch.removed || !f || f.trashed) { items.push({ externalId: ch.fileId, title: f?.name ?? ch.fileId, deleted: true }); continue; }
        const inScope = fileIds.includes(f.id) || (f.parents ?? []).some((p) => c!.folders.includes(p));
        if (f.mimeType === FOLDER) { if (inScope && !c.folders.includes(f.id)) c.folders.push(f.id); continue; }
        // Moved out of the attached folders: drop it from the index.
        items.push(inScope ? toItem(f) : { externalId: f.id, title: f.name, deleted: true });
      }
      c.pageToken = page.nextPageToken ?? page.newStartPageToken ?? c.pageToken;
      return { items, cursor: c as unknown as Record<string, unknown>, more: !!page.nextPageToken };
    },
    async fetch(doc) {
      const id = encodeURIComponent(doc.externalId);
      const mime = doc.mime ?? "";
      const token = await env.token();
      const get = async (url: string) => {
        const res = await env.fetch(url, { headers: { authorization: `Bearer ${token}` } });
        if (!res.ok) {
          if (res.status === 403) {
            const svc = googleDisabledService(await res.text().catch(() => ""));
            if (svc) throw new ConnectorError(googleDisabledMessage(svc), res.status);
          }
          throw new ConnectorError(`Drive returned ${res.status}`, res.status);
        }
        return res;
      };
      if (mime === "application/vnd.google-apps.document") return { text: htmlToText(await (await get(`${DRIVE_API}/files/${id}/export?mimeType=text/html`)).text()) };
      if (mime === "application/vnd.google-apps.spreadsheet") return { text: csvToText(await (await get(`${DRIVE_API}/files/${id}/export?mimeType=text/csv`)).text()) };
      if (mime === "application/vnd.google-apps.presentation") return { text: await (await get(`${DRIVE_API}/files/${id}/export?mimeType=text/plain`)).text() };
      if (mime.startsWith("application/vnd.google-apps.")) return { text: "" };
      const res = await get(`${DRIVE_API}/files/${id}?alt=media&supportsAllDrives=true`);
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.length > MAX_EXTRACT_BYTES) return { text: "" };
      return { text: await extractText(bytes, mime, doc.title).catch(() => "") };
    },
    async acl(doc) {
      const perms = (doc.meta?.permissions as DrivePermission[] | undefined) ?? await permissions(doc.externalId);
      return drivePermissionsToAcl(perms, env.orgDomains);
    },
    async recheck(doc, email, groupKeys) {
      let perms: DrivePermission[];
      try { perms = await permissions(doc.externalId); } catch (e) {
        if ([403, 404].includes((e as ConnectorError).status ?? 0)) return false;
        throw e;
      }
      const e = email.toLowerCase();
      const domain = e.split("@")[1] ?? "";
      return perms.some((p) => !p.deleted && (
        (p.type === "user" && p.emailAddress?.toLowerCase() === e) ||
        (p.type === "group" && !!p.emailAddress && (groupKeys.includes(p.emailAddress.toLowerCase()) || groupKeys.includes(p.emailAddress.toLowerCase().split("@")[0]!))) ||
        (p.type === "domain" && p.domain?.toLowerCase() === domain && env.orgDomains.includes(domain)) ||
        p.type === "anyone"));
    },
    async watch({ url, secret }) {
      // changes.watch: Drive POSTs to `url` with X-Goog-Channel-Token = secret on every change (≤ 7-day channels; renewed).
      const start = await getJson<{ startPageToken: string }>(env, `${DRIVE_API}/changes/startPageToken?supportsAllDrives=true`);
      const expiration = env.now() + 7 * 86_400_000 - 3_600_000;
      const ch = await getJson<{ id: string; resourceId: string; expiration?: string }>(env,
        `${DRIVE_API}/changes/watch?pageToken=${encodeURIComponent(start.startPageToken)}&${ALL}`, {
          method: "POST", body: JSON.stringify({ id: `tavix-${env.source.id}-${env.now()}`, type: "web_hook", address: url, token: secret, expiration: String(expiration) }),
        });
      return { channelId: ch.id, resourceId: ch.resourceId, expiresAt: new Date(Number(ch.expiration ?? expiration)).toISOString() };
    },
    async applyShare(doc, email) {
      const token = await env.token();
      const res = await env.fetch(`${DRIVE_API}/files/${encodeURIComponent(doc.externalId)}/permissions?sendNotificationEmail=false&supportsAllDrives=true`, {
        method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ type: "user", role: "reader", emailAddress: email }),
      });
      return res.ok;
    },
  };
}
