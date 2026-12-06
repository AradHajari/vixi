"use client";
// "Add a project": ONE command-palette surface. One input searches recent folders and GitHub repos, or takes a pasted path / link;
// two quiet actions (Choose folder…, New project…). Picking something opens a thin step inside the same surface. Desktop: the
// native picker opens straight away; web: an in-app folder browser behind a one-time consent. Presentational: everything it needs comes in through `AddApi`
// (projects-sidebar.tsx wires the real one, the UI harness a mock).
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useT } from "../../i18n/provider";
import { Icon } from "../icons";
import { Modal, Spinner } from "../../ui";
import { DEFAULT_CLONE_DIR, ageLabel, classifyAddInput, cloneTarget, samePath, tildePath, validName, type AddKind } from "./logic";
import type { Project } from "./types";
import "./code.css";

export interface BrowseResult { root: string; home: string; path: string; parent: string | null; crumbs: { name: string; path: string }[]; dirs: { name: string; path: string; git: boolean }[]; truncated: boolean }
export interface InspectResult { path: string; name: string; vcs: "git" | "none"; branch?: string | null; stacks: string[]; empty: boolean }
export interface GhRepo { fullName: string; private: boolean; description: string | null; updatedAt: string; cloneUrl: string; defaultBranch?: string }

export interface AddApi {
  /** A computer the page can reach (the desktop app's own, or a paired one through the bridge). */
  computer: { state: "none" | "ready"; name?: string };
  /** Where the project will live: the Vixi cloud computer (always there) or a paired computer; `both` when the person can switch. */
  target?: { kind: "cloud" | "computer"; both: boolean; computerName?: string };
  setTarget?: (k: "cloud" | "computer") => void;
  /** Default folder for a clone or a new project ("~" on the cloud computer: its workspace). */
  defaultDir?: string;
  /** The desktop app: a native folder picker exists. */
  pickFolder?: () => Promise<string | null>;
  home: string;
  browse(path: string | null, o: { hidden: boolean; q?: string }): Promise<BrowseResult>;
  /** The one-time consent: Vixi may list folder names under `root` (default the home folder). */
  grant(root?: string): Promise<void>;
  inspect(path: string): Promise<InspectResult>;
  existing(path: string): Project | null;
  github: { status(): Promise<boolean>; repos(q: string): Promise<GhRepo[]>; connect(): Promise<void> };
  openFolder(path: string): Promise<Project>;
  /** Adds a folder to an existing project instead of making a new one (the "Add folder" button on a project page). */
  addFolder?(project: Project, path: string): Promise<Project>;
  /** One new project holding several folders (the "Add another folder" step); named after their shared parent folder when they have one. */
  openFolders?(paths: string[]): Promise<Project>;
  clone(url: string, destDir: string, signal: AbortSignal): Promise<Project>;
  createProject(parent: string, name: string, git: boolean): Promise<Project>;
  recent: string[];
  pair?: () => void;
  /** Lands in the project (the project home with a one-line confirmation). */
  onDone(p: Project): void;
}

const codeOf = (e: unknown) => (e as { code?: string })?.code;
const msgOf = (e: unknown, fb: string) => (e instanceof Error && e.message ? e.message : fb);
type TT = (k: string, v?: Record<string, string | number>) => string;
type GhSeed = AddKind & { kind: "github" };
type View =
  | { k: "search" } | { k: "folder"; path: string } | { k: "clone"; repo: GhRepo } | { k: "new" } | { k: "nopc" }
  | { k: "browse"; then: "folder" | "dest-clone" | "dest-new" };
const seedRepo = (k: GhSeed): GhRepo => ({ fullName: `${k.owner}/${k.name}`, private: false, description: null, updatedAt: "", cloneUrl: k.url });
/** A shortcut hint means nothing on a phone (no keyboard, no hover). */
const touchOnly = () => typeof window !== "undefined" && window.matchMedia?.("(hover: none)").matches === true;
const modKey = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘O" : "Ctrl O";

export function AddProjectDialog({ open, initial, onClose, api, into }: { open: boolean; initial?: string; onClose: () => void; api: AddApi; /** Add the chosen folder to this project instead of creating a new one. */ into?: Project }) {
  const t = useT("app.code.add") as TT;
  return <Modal open={open} onClose={onClose} bare ariaLabel={t("title")} title="">{open ? <Surface initial={initial ?? ""} onClose={onClose} api={api} into={into} /> : null}</Modal>;
}

function Surface({ initial, onClose, api, into }: { initial: string; onClose: () => void; api: AddApi; into?: Project }) {
  const t = useT("app.code.add") as TT;
  const k0 = classifyAddInput(initial);
  const [view, setView] = useState<View>(k0.kind === "path" ? { k: "folder", path: k0.path } : k0.kind === "github" ? { k: "clone", repo: seedRepo(k0) } : { k: "search" });
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<string[]>([]);   // folders chosen so far for ONE new project (the "Add another folder" step)
  const [dest, setDest] = useState(api.defaultDir ?? DEFAULT_CLONE_DIR);   // where a clone or a new project goes (shared by both steps)
  const back = useCallback(() => setView({ k: "search" }), []);
  const tk = api.target?.kind;
  useEffect(() => { setDest(api.defaultDir ?? DEFAULT_CLONE_DIR); }, [tk]);   // eslint-disable-line react-hooks/exhaustive-deps -- a different target has a different default folder
  useEffect(() => { const prev = document.activeElement as HTMLElement | null; return () => prev?.focus?.(); }, []);
  const esc = (e: KeyboardEvent) => { if (e.key === "Escape" && view.k !== "search") { e.preventDefault(); e.stopPropagation(); back(); } };   // a step goes back; the search view lets the dialog close
  const choose = useCallback(async () => {
    if (api.pickFolder) {   // the desktop app is the computer: the system picker opens at once, no screen in between
      const p = await api.pickFolder();
      if (p) setView({ k: "folder", path: p });
      return;
    }
    setView(api.computer.state === "none" ? { k: "nopc" } : { k: "browse", then: "folder" });
  }, [api]);
  return (
    <div className="ap2" onKeyDown={esc} data-testid="add-project" data-view={view.k}>
      <Smooth k={view.k}>
        {view.k === "search" && !!picked.length && !into && (
          <div className="ap2-body" data-testid="add-picked"><p className="ap2-line ap2-mute">{t("pickedTitle", { count: picked.length })}</p>
            {picked.map((p) => <p key={p} className="ap2-line"><Icon name="folder" className="size-4" /><code>{tildePath(p, api.home)}</code><button className="btn btn-ghost btn-sm" aria-label={t("pickedRemove", { name: tildePath(p, api.home) })} onClick={() => setPicked((c) => c.filter((x) => x !== p))}>{t("pickedDrop")}</button></p>)}
          </div>)}
        {view.k === "search" && <Search api={api} t={t} q={q} setQ={setQ} go={setView} choose={() => void choose()} onClose={onClose} dropped={initial === "\u0000dropped"} />}
        {view.k === "folder" && <FolderView api={api} t={t} path={view.path} back={back} onClose={onClose} into={into} picked={picked} onPick={(p) => { setPicked((c) => (c.some((x) => samePath(x, p)) ? c : [...c, p])); back(); }} />}
        {view.k === "clone" && <CloneView api={api} t={t} repo={view.repo} dir={dest} back={back} onClose={onClose} pickDir={async () => { if (api.pickFolder) { const p = await api.pickFolder(); if (p) setDest(tildePath(p, api.home)); } else setView({ k: "browse", then: "dest-clone" }); }} />}
        {view.k === "new" && <NewView api={api} t={t} dir={dest} back={back} onClose={onClose} pickDir={async () => { if (api.pickFolder) { const p = await api.pickFolder(); if (p) setDest(tildePath(p, api.home)); } else setView({ k: "browse", then: "dest-new" }); }} />}
        {view.k === "nopc" && <><Head t={t} back={back} title={t("noComputerTitle")} /><div className="ap2-body">{api.pair && <button className="btn btn-primary" autoFocus onClick={api.pair}>{t("noComputerAction")}</button>}</div></>}
        {view.k === "browse" && <BrowseView api={api} t={t} back={view.then === "folder" ? back : () => setView(prevOf(view.then as "dest-clone" | "dest-new"))} useLabel={view.then === "folder" ? undefined : t("useAsLocation")} onUse={(p) => { if (view.then === "folder") setView({ k: "folder", path: p }); else { setDest(tildePath(p, api.home)); setView(prevOf(view.then as "dest-clone" | "dest-new")); } }} />}
      </Smooth>
    </div>
  );
  function prevOf(then: "dest-clone" | "dest-new"): View { return then === "dest-new" ? { k: "new" } : lastClone.current ?? { k: "search" }; }
}
const lastClone: { current: View | null } = { current: null };

/** Height follows the content smoothly and each step fades in a few px: no jump between the search list and a step. */
function Smooth({ k, children }: { k: string; children: ReactNode }) {
  const inner = useRef<HTMLDivElement>(null);
  const [h, setH] = useState<number | undefined>(undefined);
  useLayoutEffect(() => {
    const el = inner.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setH(el.offsetHeight));
    ro.observe(el); setH(el.offsetHeight);
    return () => ro.disconnect();
  }, []);
  return <div className="ap2-smooth" style={h === undefined ? undefined : { height: h }}><div ref={inner}><div key={k} className="ap2-view">{children}</div></div></div>;
}

function Head({ t, back, title, right }: { t: TT; back: () => void; title: ReactNode; right?: ReactNode }) {
  return (
    <div className="ap2-head">
      <button type="button" className="icon-btn icon-btn-sm" onClick={back} aria-label={t("back")}><Icon name="chevron-left" className="size-4" /></button>
      <span className="ap2-title">{title}</span>{right}
    </div>
  );
}

// ───────────── the one search surface ─────────────

interface Row { id: string; section: string; icon: "folder" | "code" | "plus" | "lock" | "alert" | "cloud" | "laptop"; label: string; sub?: string; right?: ReactNode; run: () => void }

function useRepos(api: AddApi, q: string) {
  const [conn, setConn] = useState<"checking" | "yes" | "no">("checking");
  const [list, setList] = useState<GhRepo[] | null>(null);
  const [err, setErr] = useState<{ msg: string; reauth: boolean } | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => { let live = true; api.github.status().then((ok) => live && setConn(ok ? "yes" : "no"), () => live && setConn("no")); return () => { live = false; }; }, [api, tick]);
  useEffect(() => {
    if (conn !== "yes") return;
    let live = true; setErr(null);
    const h = setTimeout(() => api.github.repos(q.trim()).then((r) => live && setList(r), (e) => live && setErr({ msg: msgOf(e, ""), reauth: codeOf(e) === "reauth_required" || /reconnect/i.test(msgOf(e, "")) })), q ? 180 : 0);
    return () => { live = false; clearTimeout(h); };
  }, [conn, q, api, tick]);
  return { conn, list, err, retry: () => { setList(null); setTick((n) => n + 1); }, recheck: () => { setConn("checking"); setTick((n) => n + 1); } };
}

function Search({ api, t, q, setQ, go, choose, onClose, dropped }: { api: AddApi; t: TT; q: string; setQ: (v: string) => void; go: (v: View) => void; choose: () => void; onClose: () => void; dropped: boolean }) {
  const gh = useRepos(api, q);
  const [sel, setSel] = useState(0);
  const [connecting, setConnecting] = useState(false);
  const kind = classifyAddInput(q);
  const needle = q.trim().toLowerCase();
  const connect = async () => { setConnecting(true); try { await api.github.connect(); gh.recheck(); } catch { /* the connect flow shows its own error */ } finally { setConnecting(false); } };
  const rows = useMemo(() => {
    const out: Row[] = [];
    if (kind.kind === "path") out.push({ id: "open-path", section: "", icon: "folder", label: t("openPath", { path: tildePath(kind.path, api.home) }), run: () => go({ k: "folder", path: kind.path }) });
    if (kind.kind === "github") out.push({ id: "clone-url", section: "", icon: "code", label: t("pasteRepo", { name: `${kind.owner}/${kind.name}` }), run: () => go({ k: "clone", repo: seedRepo(kind) }) });
    const rec = api.recent.filter((p) => !needle || p.toLowerCase().includes(needle)).slice(0, needle ? 4 : 3);
    for (const p of rec) out.push({ id: `r-${p}`, section: t("recent"), icon: "folder", label: tildePath(p, api.home), run: () => go({ k: "folder", path: p }) });
    if (gh.conn === "yes" && gh.list) for (const r of gh.list.slice(0, needle ? 8 : 4)) {
      const [owner, name] = r.fullName.split("/");
      out.push({ id: `g-${r.fullName}`, section: t("github"), icon: "code", label: name ?? r.fullName, sub: owner, right: <>{r.private && <Icon name="lock" className="size-3" aria-label={t("private")} />}<span className="ap2-age">{ageLabel(r.updatedAt || null)}</span></>, run: () => go({ k: "clone", repo: r }) });
    }
    if (gh.conn === "no" || gh.err?.reauth) out.push({ id: "gh-connect", section: t("github"), icon: "code", label: gh.err?.reauth ? t("ghReconnect") : t("ghConnectRow"), right: connecting ? <Spinner className="size-3.5" /> : undefined, run: () => void connect() });
    if (!needle || t("choose").toLowerCase().includes(needle)) out.push({ id: "choose", section: "", icon: "folder", label: t("choose"), right: touchOnly() ? undefined : <span className="kbd">{modKey}</span>, run: choose });
    if (!needle || t("newAction").toLowerCase().includes(needle)) out.push({ id: "new", section: "", icon: "plus", label: t("newAction"), run: () => go({ k: "new" }) });
    const tg = api.target;
    if (tg?.both && !needle) out.push({ id: "target", section: "", icon: tg.kind === "cloud" ? "cloud" : "laptop", label: tg.kind === "cloud" ? t("targetCloud") : t("targetComputer", { computer: tg.computerName ?? t("thisComputer") }), right: <span className="ap2-mute">{t("targetSwitch")}</span>, run: () => api.setTarget?.(tg.kind === "cloud" ? "computer" : "cloud") });
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind.kind, q, api.recent, api.home, api.target?.kind, api.target?.both, gh.conn, gh.list, gh.err, connecting]);
  useEffect(() => setSel(0), [q]);
  const note = kind.kind === "other-host" ? t("pasteHost", { host: kind.host }) : kind.kind === "invalid" && !rows.some((r) => r.section) ? t("pasteInvalid") : dropped && !q ? t("droppedNoPath") : null;
  const loading = gh.conn === "yes" && gh.list === null && !gh.err;
  const key = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown") { e.preventDefault(); setSel((s) => Math.min(s + 1, rows.length - 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setSel((s) => Math.max(s - 1, 0)); }
    else if (e.key === "Enter") { e.preventDefault(); rows[sel]?.run(); }
    else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "o") { e.preventDefault(); e.stopPropagation(); choose(); }
  };
  useEffect(() => { document.getElementById(`ap2-${sel}`)?.scrollIntoView({ block: "nearest" }); }, [sel]);
  let last = "\u0001";
  const isAct = (r: Row) => r.id === "choose" || r.id === "new" || r.id === "target";
  const item = (r: Row, i: number) => (
    <button id={`ap2-${i}`} role="option" aria-selected={i === sel} className="menu-item" data-active={i === sel} data-testid={`add-row-${r.id.split("-")[0]}`} onMouseMove={() => setSel(i)} onClick={r.run}>
      <Icon name={r.icon} /><span className="ap2-l">{r.label}</span>{r.sub && <span className="ap2-s">{r.sub}</span>}{r.right && <span className="ap2-r">{r.right}</span>}
    </button>
  );
  return (
    <>
      <input className="ap2-in" autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("placeholder")} aria-label={t("placeholder")} spellCheck={false} role="combobox" aria-expanded aria-controls="ap2-list" aria-activedescendant={rows[sel] ? `ap2-${sel}` : undefined} onKeyDown={key} data-testid="add-input" />
      <div className="ap2-list" id="ap2-list" role="listbox" aria-label={t("title")} aria-busy={loading}>
        {rows.map((r, i) => {
          if (isAct(r)) return null;
          const head = r.section !== last ? (last = r.section, r.section ? <div className="ap2-grp" role="presentation">{r.section}</div> : null) : null;
          return <div key={r.id} role="presentation">{head}{item(r, i)}</div>;
        })}
        {loading && <div className="ap2-sk" aria-hidden />}
        {gh.err && !gh.err.reauth && <p className="ap2-note" role="alert">{gh.err.msg || t("ghError")} <button className="btn btn-ghost btn-sm" onClick={gh.retry}>{t("retry")}</button></p>}
        {note && <p className="ap2-note" role="status">{note}</p>}
        {needle && kind.kind !== "path" && kind.kind !== "github" && !loading && !rows.some((r) => r.section) && !note && <p className="ap2-note">{t("noMatch", { q })}</p>}
      </div>
      <div className="ap2-actions" role="presentation">{rows.map((r, i) => (isAct(r) ? <div key={r.id} role="presentation">{item(r, i)}</div> : null))}</div>
    </>
  );
}

// ───────────── steps inside the same surface ─────────────

function Foot({ children }: { children: ReactNode }) { return <div className="ap2-foot">{children}</div>; }

function FolderView({ api, t, path, back, onClose, into, picked, onPick }: { api: AddApi; t: TT; path: string; back: () => void; onClose: () => void; into?: Project; picked: string[]; onPick: (path: string) => void }) {
  const [r, setR] = useState<InspectResult | null>(null);
  const [e, setE] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [kids, setKids] = useState<string[]>([]);   // git repos directly inside a plain folder (a folder that holds several repos)
  useEffect(() => {
    setKids([]);
    if (into || r?.vcs !== "none") return;
    let live = true;
    api.browse(path, { hidden: false }).then((b) => live && setKids(b.dirs.filter((d) => d.git).map((d) => d.path)), () => undefined);
    return () => { live = false; };
  }, [api, path, r?.vcs, into]);
  useEffect(() => { let live = true; setR(null); setE(""); api.inspect(path).then((x) => live && setR(x), (x) => live && setE(msgOf(x, t("errGeneric")))); return () => { live = false; }; }, [api, path, t]);
  const here = !!into && into.repos.some((x) => samePath(x.path, r?.path ?? path));   // already one of this project's folders
  const ex = into ? null : api.existing(r?.path ?? path);
  const line = r ? [r.vcs === "git" ? t("gitRepo") : r.empty ? t("emptyFolder") : t("notGit"), r.branch && r.vcs === "git" ? r.branch : null, r.stacks.length ? t("detected", { stacks: r.stacks.join(", ") }) : null].filter(Boolean).join(" · ") : null;
  const openAll = async () => { setBusy(true); setErr(""); try { const p = await api.openFolders!(kids); api.onDone(p); onClose(); } catch (x) { setErr(msgOf(x, t("errGeneric"))); } finally { setBusy(false); } };
  const open = async () => { setBusy(true); setErr(""); try { const all = [...picked.filter((x) => !samePath(x, path)), path];
      const p = into && api.addFolder ? await api.addFolder(into, path) : all.length > 1 && api.openFolders ? await api.openFolders(all) : ex ?? (await api.openFolder(path)); api.onDone(p); onClose(); } catch (x) { setErr(msgOf(x, t("errGeneric"))); } finally { setBusy(false); } };
  return (
    <div onKeyDown={(ev) => { if (ev.key === "Enter" && r && !busy && (ev.target as HTMLElement).tagName !== "BUTTON") { ev.preventDefault(); void open(); } }}>
      <Head t={t} back={back} title={tildePath(path, api.home)} />
      <div className="ap2-body" data-testid="add-valid" aria-live="polite">
        {e ? <p className="ap2-line" data-bad role="alert"><Icon name="alert" className="size-4" />{e}</p>
          : <p className="ap2-line">{r ? <Icon name="check-circle" className="size-4 ap2-ok" /> : <Spinner className="size-4" />}<span>{line ?? t("checking")}</span></p>}
        {ex && <p className="ap2-line ap2-mute">{t("already", { name: ex.name })}</p>}
        {here && <p className="ap2-line ap2-mute">{t("alreadyHere", { name: into!.name })}</p>}
        {err && <p className="ap2-line" data-bad role="alert">{err}</p>}
      </div>
      <Foot>{kids.length > 1 && !into && api.openFolders && <button className="btn btn-secondary" data-testid="add-all-repos" disabled={busy} onClick={openAll}>{t("addAllRepos", { count: kids.length })}</button>}{!into && !ex && api.openFolders && <button className="btn btn-ghost" data-testid="add-another" disabled={!r || busy || here} onClick={() => onPick(path)}>{t("addAnother")}</button>}<button className="btn btn-primary" autoFocus data-testid="add-open" disabled={!r || busy || here} onClick={open}>{busy && <Spinner className="size-4" />}{ex ? t("openExisting", { name: ex.name }) : into ? t("addToProject", { name: into.name }) : picked.filter((x) => !samePath(x, path)).length ? t("createWithFolders", { count: picked.filter((x) => !samePath(x, path)).length + 1 }) : t("openProject")}</button></Foot>
    </div>
  );
}

function Where({ t, dir, name, onChange, disabled, label = "cloneInto" }: { t: TT; dir: string; name: string; onChange: () => void; disabled?: boolean; label?: string }) {
  return <div className="ap2-where"><span className="ap2-mute">{t(label)}</span><code data-testid="add-dest">{name ? cloneTarget(dir, name) : dir}</code><button type="button" className="btn btn-ghost btn-sm" data-testid="add-dest-change" disabled={disabled} onClick={onChange}>{t("destChange")}</button></div>;
}

function CloneView({ api, t, repo, dir, back, onClose, pickDir }: { api: AddApi; t: TT; repo: GhRepo; dir: string; back: () => void; onClose: () => void; pickDir: () => void }) {
  const name = repo.fullName.split("/")[1]!;
  const [state, setState] = useState<"idle" | "busy" | "error">("idle");
  const [fail, setFail] = useState<{ code?: string; msg: string } | null>(null);
  const [secs, setSecs] = useState(0);
  const ctl = useRef<AbortController | null>(null);
  lastClone.current = { k: "clone", repo };
  useEffect(() => { if (state !== "busy") return; setSecs(0); const h = setInterval(() => setSecs((s) => s + 1), 1000); return () => clearInterval(h); }, [state]);
  const run = async () => {
    ctl.current = new AbortController(); setState("busy"); setFail(null);
    try { const p = await api.clone(repo.cloneUrl, dir, ctl.current.signal); api.onDone(p); onClose(); }
    catch (e) { if ((e as Error).name === "AbortError") { setState("idle"); return; } setFail({ code: codeOf(e), msg: msgOf(e, t("cloneFailed")) }); setState("error"); }
  };
  const allow = async () => { try { await api.grant(dir.startsWith("~") ? api.home + dir.slice(1) : dir); await run(); } catch (e) { setFail({ msg: msgOf(e, t("errGeneric")) }); setState("error"); } };
  const dest = cloneTarget(dir, name);
  const access = fail?.code === "not_granted" || fail?.code === "outside_root";
  return (
    <div onKeyDown={(ev) => { if (ev.key === "Enter" && state !== "busy" && (ev.target as HTMLElement).tagName !== "BUTTON") { ev.preventDefault(); void run(); } }} data-testid="add-clone">
      <Head t={t} back={back} title={repo.fullName} right={repo.private ? <Icon name="lock" className="size-3.5 ap2-mute" aria-label={t("private")} /> : undefined} />
      <div className="ap2-body">
        <Where t={t} dir={dir} name={name} onChange={pickDir} disabled={state === "busy"} />
        {state === "busy" && <div className="ap2-prog" role="status"><div className="ap2-bar" aria-hidden /><p className="ap2-line ap2-mute">{t("cloning", { repo: name })} {secs}s <button className="btn btn-ghost btn-sm" onClick={() => ctl.current?.abort()}>{t("cancelClone")}</button></p></div>}
        {state === "error" && fail && (
          <p className="ap2-line" data-bad role="alert" data-testid="add-clone-error">
            <span>{fail.code === "exists" ? t("exists", { path: dest }) : access ? t("accessBody", { dir }) : fail.msg}</span>
            {fail.code === "exists" && <button className="btn btn-ghost btn-sm" onClick={async () => { try { const p = await api.openFolder(dest); api.onDone(p); onClose(); } catch (e) { setFail({ msg: msgOf(e, t("errGeneric")) }); } }}>{t("openIt")}</button>}
            {access && <button className="btn btn-ghost btn-sm" onClick={allow}>{t("accessAllow", { dir })}</button>}
            {(fail.code === "reauth_required" || /reconnect/i.test(fail.msg)) && <button className="btn btn-ghost btn-sm" onClick={back}>{t("ghReconnect")}</button>}
          </p>
        )}
      </div>
      <Foot><button className="btn btn-primary" autoFocus data-testid="add-clone-go" disabled={state === "busy"} onClick={run}>{state === "busy" && <Spinner className="size-4" />}{t("cloneBtn")}</button></Foot>
    </div>
  );
}

function NewView({ api, t, dir, back, onClose, pickDir }: { api: AddApi; t: TT; dir: string; back: () => void; onClose: () => void; pickDir: () => void }) {
  const [name, setName] = useState("");
  const [git, setGit] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<{ code?: string; msg: string } | null>(null);
  const ok = name === "" || validName(name);
  const create = async () => { setBusy(true); setErr(null); try { api.onDone(await api.createProject(dir, name, git)); onClose(); } catch (e) { setErr({ code: codeOf(e), msg: msgOf(e, t("errGeneric")) }); } finally { setBusy(false); } };
  const allow = async () => { try { await api.grant(dir.startsWith("~") ? api.home + dir.slice(1) : dir); await create(); } catch (e) { setErr({ msg: msgOf(e, t("errGeneric")) }); } };
  lastClone.current = null;
  const access = err?.code === "not_granted" || err?.code === "outside_root";
  return (
    <form data-testid="add-new" onSubmit={(e) => { e.preventDefault(); if (name && ok && !busy) void create(); }}>
      <Head t={t} back={back} title={t("newProject")} />
      <div className="ap2-body">
        <input className="input" autoFocus value={name} onChange={(e) => { setName(e.target.value); setErr(null); }} placeholder={t("namePlaceholder")} aria-label={t("projectName")} aria-invalid={!ok} spellCheck={false} />
        {!ok && <p className="ap2-line" data-bad role="alert">{t("nameInvalid")}</p>}
        <Where t={t} dir={dir} name={name && ok ? name : ""} onChange={pickDir} label="createIn" />
        <label className="ap2-check"><input type="checkbox" checked={git} onChange={(e) => setGit(e.target.checked)} />{t("initGit")}</label>
        {err && <p className="ap2-line" data-bad role="alert">{err.code === "exists" ? t("nameExists", { name }) : access ? t("accessBody", { dir }) : err.msg}{access && <button type="button" className="btn btn-ghost btn-sm" onClick={allow}>{t("accessAllow", { dir })}</button>}</p>}
      </div>
      <Foot><button type="submit" className="btn btn-primary" data-testid="add-create" disabled={!name || !ok || busy}>{busy && <Spinner className="size-4" />}{t("createProject")}</button></Foot>
    </form>
  );
}

// ───────────── the in-app folder browser (web) ─────────────

function BrowseView({ api, t, back, onUse, useLabel }: { api: AddApi; t: TT; back: () => void; onUse: (p: string) => void; useLabel?: string }) {
  const [path, setPath] = useState<string | null>(null);
  const [hidden, setHidden] = useState(false);
  const [q, setQ] = useState("");
  const [res, setRes] = useState<BrowseResult | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "consent" | "error">("loading");
  const [err, setErr] = useState("");
  const [sel, setSel] = useState(0);
  const [granting, setGranting] = useState(false);
  const load = useCallback(() => {
    setState("loading");
    let live = true;
    api.browse(path, { hidden, q }).then((r) => { if (live) { setRes(r); setState("ready"); } }, (e) => { if (!live) return; if (codeOf(e) === "not_granted") setState("consent"); else { setErr(msgOf(e, "")); setState("error"); } });
    return () => { live = false; };
  }, [api, path, hidden, q]);
  useEffect(() => { const h = setTimeout(load, q ? 160 : 0); return () => clearTimeout(h); }, [load, q]);
  const dirs = res?.dirs ?? [];
  useEffect(() => setSel(0), [res?.path, q]);
  const enter = (p: string) => { setQ(""); setPath(p); };
  const key = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown") { e.preventDefault(); setSel((i) => Math.min(dirs.length - 1, i + 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setSel((i) => Math.max(0, i - 1)); }
    else if (e.key === "ArrowRight" && dirs[sel] && !q) { e.preventDefault(); enter(dirs[sel]!.path); }
    else if (e.key === "ArrowLeft" && !q && res?.parent) { e.preventDefault(); enter(res.parent); }
    else if (e.key === "Enter" && dirs[sel]) { e.preventDefault(); enter(dirs[sel]!.path); }
    else if (e.key === "Enter" && res) { e.preventDefault(); onUse(res.path); }
  };
  const label = useLabel ?? (res ? t("useFolder", { name: tildePath(res.path, api.home) }) : "");
  return (
    <div data-testid="add-browser">
      <Head t={t} back={back} title={<nav className="ap2-crumbs" aria-label={t("crumbs")}>{(res?.crumbs ?? []).map((c, i, a) => <span key={c.path}><button className="btn btn-ghost btn-sm" aria-current={i === a.length - 1} onClick={() => enter(c.path)}>{c.name}</button>{i < a.length - 1 && <span className="ap2-mute"> / </span>}</span>)}</nav>}
        right={<label className="ap2-hid"><input type="checkbox" checked={hidden} onChange={(e) => setHidden(e.target.checked)} />{t("showHidden")}</label>} />
      {state === "consent" ? (
        <div className="ap2-body" data-testid="add-consent">
          <p className="ap2-line"><Icon name="shield" className="size-4" /><span>{t("consentTitle", { computer: api.computer.name ?? t("thisComputer") })}<br /><span className="ap2-mute">{t("consentShort")}</span></span></p>
          <Foot><button className="btn btn-primary" autoFocus disabled={granting} onClick={async () => { setGranting(true); try { await api.grant(); load(); } catch (e) { setErr(msgOf(e, t("errGeneric"))); setState("error"); } finally { setGranting(false); } }}>{granting && <Spinner className="size-4" />}{t("consentAllow")}</button></Foot>
        </div>
      ) : (
        <>
          <input className="ap2-in ap2-in2" autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("searchFolders")} aria-label={t("searchFolders")} spellCheck={false} onKeyDown={key} />
          <div className="ap2-list ap2-dirs" role="listbox" aria-label={t("folders")} aria-busy={state === "loading"}>
            {state === "loading" && !res && <div className="ap2-sk" aria-hidden />}
            {state === "error" && <p className="ap2-note" role="alert">{err || t("errGeneric")} <button className="btn btn-ghost btn-sm" onClick={load}>{t("retry")}</button></p>}
            {state !== "error" && res && !dirs.length && <p className="ap2-note">{q ? t("noMatch", { q }) : t("emptyDir")}</p>}
            {dirs.map((d, i) => (
              <button key={d.path} role="option" aria-selected={i === sel} className="menu-item" data-active={i === sel} onMouseMove={() => setSel(i)} onClick={() => enter(d.path)}>
                <Icon name="folder" /><span className="ap2-l">{d.name}</span>{d.git && <span className="ap2-s">{t("gitBadge")}</span>}
              </button>
            ))}
            {res?.truncated && <p className="ap2-note">{t("truncated")}</p>}
          </div>
          <Foot><button className="btn btn-primary" data-testid="add-use-folder" disabled={!res} onClick={() => res && onUse(res.path)}>{label}</button></Foot>
        </>
      )}
    </div>
  );
}
