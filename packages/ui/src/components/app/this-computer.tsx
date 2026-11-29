"use client";
// Settings → "This computer" → "Folders Vixi may use" and "Launch at login" (desktop app with the bundled node). Without a
// folder a local runner has no file access; the node's `no_workspaces` error sends people here ("Add a folder").
import { useCallback, useEffect, useState } from "react";
import { errorMessage } from "../../lib/hermes";
import { getHost, type Host, type HostFolder } from "../../platform/host";
import { useT } from "../i18n/provider";
import { Spinner, Toggle } from "../ui";
import { Card, Group, SettingRow } from "./page-kit";

const EN: Record<string, string> = {
  title: "Folders Vixi may use",
  hint: "Vixi can read and change files only inside these folders on this computer.",
  add: "Add a folder",
  empty: "No folders yet. Add one so Vixi can work with files on this computer.",
  remove: "Remove",
  allow: "Allow {name}",
  launchAtLogin: "Launch at login",
  launchAtLoginHint: "Start Vixi AI when you sign in to this computer, so it can work for you while it is on.",
};

function useCopy() {
  const t = useT("app.settings.thisComputer");
  return (key: keyof typeof EN & string, vars?: Record<string, string>) =>
    t.has(key) ? t(key, vars) : t.format(EN[key]!, vars);
}

/** The last path segment ("/Users/a/Projects/" → "Projects"; "C:\\Work" → "Work"). */
export function folderName(path: string): string {
  const parts = path.replace(/[\\/]+$/, "").split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

/** The list after adding `f` (an existing path is switched on in place, a new one goes last). */
export function withFolder(list: HostFolder[], f: HostFolder): HostFolder[] {
  return list.some((x) => x.path === f.path) ? list.map((x) => (x.path === f.path ? f : x)) : [...list, f];
}

export function FolderList({ folders, busy, onAdd, onSet, onRemove }: {
  folders: HostFolder[] | null; busy: boolean; onAdd: () => void; onSet: (path: string, on: boolean) => void; onRemove: (path: string) => void;
}) {
  const c = useCopy();
  return (
    <>
      {folders === null ? <div className="group-row"><Spinner /></div>
        : folders.length === 0 ? <div className="group-row"><p className="group-detail" data-testid="this-computer-no-folders">{c("empty")}</p></div>
        : folders.map((f) => (
          <SettingRow key={f.path} title={folderName(f.path)} description={<span className="break-all">{f.path}</span>} trailing>
            <span className="flex items-center gap-2">
              <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => onRemove(f.path)}>{c("remove")}</button>
              <Toggle label={c("allow", { name: folderName(f.path) })} checked={f.enabled} disabled={busy} onChange={(v) => onSet(f.path, v)} />
            </span>
          </SettingRow>
        ))}
      <div className="group-row">
        <button type="button" className="btn btn-primary btn-sm" data-testid="this-computer-add-folder" disabled={busy} onClick={onAdd}>{c("add")}</button>
      </div>
    </>
  );
}

export function ThisComputerCard({ host = getHost() }: { host?: Host }) {
  const c = useCopy();
  const pc = host.thisComputer;
  const [folders, setFolders] = useState<HostFolder[] | null>(null);
  // null = loading; "unknown" = the helper could not say (older app): the row is hidden rather than spinning forever.
  const [login, setLogin] = useState<boolean | null | "unknown">(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const tw = useT("app.windows");
  const reopen = host.windows?.reopenAtLaunch;
  const [reopenOn, setReopenOn] = useState<boolean | null>(null);
  useEffect(() => { reopen?.get().then(setReopenOn, () => setReopenOn(true)); }, [reopen]);
  const reload = useCallback(async () => {
    if (!pc) return;
    try { setFolders(await pc.folders()); } catch (e) { setFolders([]); setErr(errorMessage(e)); }
  }, [pc]);
  useEffect(() => {
    void reload();
    pc?.launchAtLogin?.get().then((v) => setLogin(!!v), () => setLogin("unknown"));
  }, [pc, reload]);
  if (!pc) return null;

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setErr(null);
    try { await fn(); } catch (e) { setErr(errorMessage(e)); await reload(); } finally { setBusy(false); }
  }
  const add = () => run(async () => { const f = await pc.add(); if (f) setFolders((l) => withFolder(l ?? [], f)); });
  const set = (path: string, on: boolean) => run(async () => { await pc.set(path, on); setFolders((l) => (l ?? []).map((x) => (x.path === path ? { ...x, enabled: on } : x))); });
  const remove = (path: string) => run(async () => { await pc.remove(path); setFolders((l) => (l ?? []).filter((x) => x.path !== path)); });
  const toggleLogin = (on: boolean) => run(async () => { await pc.launchAtLogin!.set(on); setLogin(on); });

  return (
    <Group id="this-computer-folders" title={c("title")} description={c("hint")}>
      <Card>
        <FolderList folders={folders} busy={busy} onAdd={() => void add()} onSet={(p, v) => void set(p, v)} onRemove={(p) => void remove(p)} />
        {err && <div className="group-row"><p role="alert" className="group-detail text-danger">{err}</p></div>}
      </Card>
      {reopen && (
        <Card className="mt-3">
          <SettingRow title={tw("reopen")} htmlFor="reopen-windows" description={tw("reopenHint")} trailing>
            {reopenOn === null ? <Spinner /> : <Toggle id="reopen-windows" label={tw("reopen")} checked={reopenOn} onChange={(v) => { setReopenOn(v); void reopen.set(v).catch(() => setReopenOn(!v)); }} />}
          </SettingRow>
        </Card>
      )}
      {pc.launchAtLogin && login !== "unknown" && (
        <Card className="mt-3">
          <SettingRow title={c("launchAtLogin")} htmlFor="launch-at-login" description={c("launchAtLoginHint")} trailing>
            {login === null ? <Spinner /> : <Toggle id="launch-at-login" label={c("launchAtLogin")} checked={login} disabled={busy} onChange={(v) => void toggleLogin(v)} />}
          </SettingRow>
        </Card>
      )}
    </Group>
  );
}
