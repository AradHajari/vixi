// In-memory Google Drive v3 (the endpoints the drive connector uses), served through an injected fetch.
// Response shapes follow the real API (files, permissions, changes with page tokens).
import type { DrivePermission } from "../src/services/knowledge/connectors/drive";

export interface FakeFile {
  id: string; name: string; mimeType: string; parents: string[]; modifiedTime: string; owners: Array<{ emailAddress: string }>;
  permissions: DrivePermission[]; content: string; trashed?: boolean;
}

const j = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

export class FakeDrive {
  files = new Map<string, FakeFile>();
  changes: string[] = [];
  calls: string[] = [];
  watches: Array<Record<string, unknown>> = [];
  private pid = 0;
  private t = Date.parse("2026-10-01T00:00:00Z");

  add(f: Partial<FakeFile> & { id: string; name: string; content?: string }) {
    this.t += 60_000;
    const file: FakeFile = {
      mimeType: "application/vnd.google-apps.document", parents: [], owners: [], permissions: [], content: "", modifiedTime: new Date(this.t).toISOString(), ...f,
    } as FakeFile;
    file.permissions = file.permissions.map((p) => ({ ...p, id: (p as { id?: string }).id ?? `perm${++this.pid}` }));
    this.files.set(file.id, file);
    this.changes.push(file.id);
    return file;
  }
  update(id: string, patch: Partial<FakeFile>, opts: { content?: boolean } = { content: true }) {
    const f = this.files.get(id)!;
    this.t += 60_000;
    Object.assign(f, patch, opts.content ? { modifiedTime: new Date(this.t).toISOString() } : {});
    f.permissions = f.permissions.map((p) => ({ ...p, id: p.id ?? `perm${++this.pid}` }));
    this.changes.push(id);
  }
  /** Removes a permission (Drive records a change, but nothing syncs until the next sync job). */
  revoke(id: string, email: string) {
    const f = this.files.get(id)!;
    f.permissions = f.permissions.filter((p) => p.emailAddress?.toLowerCase() !== email.toLowerCase());
    this.changes.push(id);
  }
  json(f: FakeFile) {
    return { id: f.id, name: f.name, mimeType: f.mimeType, trashed: !!f.trashed, parents: f.parents, modifiedTime: f.modifiedTime,
      webViewLink: `https://docs.google.com/document/d/${f.id}/edit`, owners: f.owners, permissions: f.permissions };
  }

  fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const method = (init.method ?? "GET").toUpperCase();
    this.calls.push(`${method} ${url.pathname}${url.search}`);
    if (!String(input).startsWith("https://www.googleapis.com/drive/v3/")) return j(404, { error: { code: 404 } });
    const path = url.pathname.replace("/drive/v3/", "");
    if (path === "changes/startPageToken") return j(200, { kind: "drive#startPageToken", startPageToken: String(this.changes.length) });
    if (path === "changes") {
      const from = Number(url.searchParams.get("pageToken"));
      const ids = this.changes.slice(from);
      return j(200, { kind: "drive#changeList", newStartPageToken: String(this.changes.length),
        changes: ids.map((id) => { const f = this.files.get(id); return f ? { kind: "drive#change", fileId: id, removed: false, file: this.json(f) } : { fileId: id, removed: true }; }) });
    }
    if (path === "changes/watch" && method === "POST") {
      const b = JSON.parse(String(init.body)) as Record<string, unknown>;
      this.watches.push({ ...b, pageToken: url.searchParams.get("pageToken") });
      return j(200, { kind: "api#channel", id: b.id, resourceId: "res-1", expiration: b.expiration });
    }
    if (path === "files" && url.searchParams.get("q") === "trashed=false") {
      return j(200, { kind: "drive#fileList", files: [...this.files.values()].filter((f) => !f.trashed).map((f) => this.json(f)) });
    }
    const dm = /^files\/([^/]+)\/permissions\/([^/]+)$/.exec(path);
    if (dm && method === "DELETE") {
      const f = this.files.get(decodeURIComponent(dm[1]!));
      const pid = decodeURIComponent(dm[2]!);
      if (!f || !f.permissions.some((p) => (p as { id?: string }).id === pid)) return j(404, { error: { code: 404, message: "Permission not found" } });
      f.permissions = f.permissions.filter((p) => (p as { id?: string }).id !== pid);
      this.changes.push(f.id);
      return new Response(null, { status: 204 });
    }
    if (path === "files") {
      const m = /'([^']+)' in parents/.exec(url.searchParams.get("q") ?? "");
      const files = [...this.files.values()].filter((f) => m && f.parents.includes(m[1]!) && !f.trashed);
      return j(200, { kind: "drive#fileList", files: files.map((f) => this.json(f)) });
    }
    const pm = /^files\/([^/]+)\/permissions$/.exec(path);
    if (pm) {
      const f = this.files.get(decodeURIComponent(pm[1]!));
      if (!f) return j(404, { error: { code: 404, message: "File not found" } });
      if (method === "POST") {
        const b = JSON.parse(String(init.body)) as DrivePermission;
        f.permissions.push({ type: b.type, role: b.role, emailAddress: b.emailAddress, id: `perm${++this.pid}` } as DrivePermission);
        this.changes.push(f.id);
        return j(200, { kind: "drive#permission", id: `p${f.permissions.length}`, ...b });
      }
      return j(200, { kind: "drive#permissionList", permissions: f.permissions });
    }
    const em = /^files\/([^/]+)\/export$/.exec(path);
    if (em) {
      const f = this.files.get(decodeURIComponent(em[1]!));
      if (!f) return j(404, { error: { code: 404 } });
      const type = url.searchParams.get("mimeType");
      if (type === "text/html") return new Response(`<html><body><h1>${f.name}</h1>${f.content.split("\n\n").map((p) => `<p>${p}</p>`).join("")}</body></html>`, { status: 200, headers: { "content-type": "text/html" } });
      return new Response(f.content, { status: 200 });
    }
    const fm = /^files\/([^/]+)$/.exec(path);
    if (fm) {
      const f = this.files.get(decodeURIComponent(fm[1]!));
      if (!f) return j(404, { error: { code: 404, message: "File not found" } });
      if (url.searchParams.get("alt") === "media") return new Response(f.content, { status: 200 });
      return j(200, this.json(f));
    }
    return j(404, { error: { code: 404 } });
  }) as typeof fetch;
}
