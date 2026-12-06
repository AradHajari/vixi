"use client";
// Git panel: status with stage / unstage per file, commit with an AI message, branches (switch, create, delete), push and
// pull, stash, merge and rebase, PR create / view. Destructive actions confirm with exactly what will be lost.
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useT } from "../../i18n/provider";
import { Icon } from "../icons";
import { Modal, Skeleton, Spinner, cx } from "../../ui";
import { ageLabel, fileCounts } from "./logic";
import { Pop } from "./pop";
import type { GitApi, GitBranch, GitCommit, GitFile, GitStash, GitStatus, PullRequest } from "./types";
import "./code.css";

type Tab = "changes" | "branches" | "history";
type Confirm = { kind: "discard"; paths: string[] } | { kind: "force-push" } | { kind: "delete-branch"; branch: GitBranch } | { kind: "stash-drop"; stash: GitStash };

export interface GitPanelProps {
  api: GitApi; repoId: string; repoName?: string;
  /** The file whose diff is open (highlighted). */
  activePath?: string | null; onOpenDiff: (path: string, staged: boolean) => void;
  onChanged?: (s: GitStatus) => void;
  /** Branch names a chat's worktree already uses (cannot be checked out here). */
  tick?: number;
}

const CH: Record<GitFile["change"], string> = { modified: "M", added: "A", deleted: "D", renamed: "R", untracked: "U", conflicted: "!" };

export function GitPanel({ api, repoId, repoName, activePath, onOpenDiff, onChanged, tick }: GitPanelProps) {
  const t = useT("app.code.git");
  const [status, setStatus] = useState<GitStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("changes");
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState("");
  const [suggesting, setSuggesting] = useState(false);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pr, setPr] = useState<PullRequest | null | undefined>(undefined);
  const [prOpen, setPrOpen] = useState(false);

  const load = useCallback(async () => {
    try { const s = await api.status(repoId); setStatus(s); setError(null); onChanged?.(s); } catch (e) { setError(e instanceof Error && e.message ? e.message : t("loadFailed")); }
  }, [api, repoId, onChanged, t]);
  useEffect(() => { setStatus(null); void load(); }, [load, tick]);
  useEffect(() => { let live = true; api.pullRequest(repoId).then((p) => live && setPr(p), () => live && setPr(null)); return () => { live = false; }; }, [api, repoId, status?.branch]);

  const run = async (label: string, fn: () => Promise<unknown>) => {
    setBusy(label); setNotice(null);
    try { await fn(); await load(); } catch (e) { setNotice(e instanceof Error && e.message ? e.message : t("failed")); } finally { setBusy(null); }
  };
  const staged = useMemo(() => status?.files.filter((f) => f.staged) ?? [], [status]);
  const unstaged = useMemo(() => status?.files.filter((f) => f.unstaged) ?? [], [status]);

  if (error && !status) return <div className="gp-empty" role="alert"><Icon name="alert" className="size-6" /><p>{error}</p><button className="btn btn-secondary btn-sm" onClick={() => void load()}>{t("retry")}</button></div>;
  if (!status) return <div className="gp-skel" role="status" aria-busy="true" aria-label={t("loading")}>{Array.from({ length: 7 }, (_, i) => <Skeleton key={i} className="h-5" />)}</div>;

  const counts = fileCounts(status.files);
  const suggest = async () => { setSuggesting(true); try { setMsg(await api.suggestMessage(repoId)); } catch { setNotice(t("suggestFailed")); } finally { setSuggesting(false); } };
  const fileRow = (f: GitFile, isStaged: boolean) => {
    const slash = f.path.lastIndexOf("/");
    return (
      <div key={`${isStaged}${f.path}`} className="gp-file" aria-current={activePath === f.path || undefined}>
        <span className="gp-ch" data-c={f.change} title={t(`change.${f.change}`)}>{CH[f.change]}</span>
        <button className="gp-fname" title={f.path} onClick={() => onOpenDiff(f.path, isStaged)}><span className="gp-fdir">{slash >= 0 ? f.path.slice(0, slash + 1) : ""}</span>{f.path.slice(slash + 1)}</button>
        {(f.additions > 0 || f.deletions > 0) && <span className="gp-num"><span className="cd-plus">+{f.additions}</span> <span className="cd-minus">-{f.deletions}</span></span>}
        <span className="gp-fa">
          {!isStaged && f.change !== "untracked" && <button className="icon-btn icon-btn-sm" aria-label={t("discardFile", { path: f.path })} title={t("discardFile", { path: f.path })} onClick={() => setConfirm({ kind: "discard", paths: [f.path] })}><Icon name="retry" className="size-3.5" /></button>}
          <button className="icon-btn icon-btn-sm" aria-label={t(isStaged ? "unstageFile" : "stageFile", { path: f.path })} title={t(isStaged ? "unstageFile" : "stageFile", { path: f.path })} onClick={() => run("stage", () => (isStaged ? api.unstage(repoId, [f.path]) : api.stage(repoId, [f.path])))}><Icon name={isStaged ? "x" : "plus"} className="size-3.5" /></button>
        </span>
      </div>
    );
  };

  return (
    <section className="gp" aria-label={t("title")}>
      <div className="gp-head">
        <BranchMenu api={api} repoId={repoId} current={status.branch} dirty={status.files.length} onDone={load} run={run} />
        {(status.ahead > 0 || status.behind > 0) && <span className="gp-ab" aria-label={t("aheadBehind", { ahead: status.ahead, behind: status.behind })}>{status.ahead > 0 && `↑${status.ahead} `}{status.behind > 0 && `↓${status.behind}`}</span>}
        <span className="gp-sp" />
        <button className="icon-btn icon-btn-sm" aria-label={t("pull")} title={t("pull")} disabled={!!busy} onClick={() => run("pull", () => api.pull(repoId))}>{busy === "pull" ? <Spinner className="size-3.5" /> : <Icon name="download" className="size-4" />}</button>
        <button className="icon-btn icon-btn-sm" aria-label={t("push")} title={t("push")} disabled={!!busy} onClick={() => (status.behind > 0 ? setConfirm({ kind: "force-push" }) : run("push", () => api.push(repoId, { setUpstream: !status.upstream })))}>{busy === "push" ? <Spinner className="size-3.5" /> : <Icon name="upload" className="size-4" />}</button>
        <Pop label={t("more")} align="end" trigger={({ toggle, props }) => <button className="icon-btn icon-btn-sm" aria-label={t("more")} title={t("more")} onClick={toggle} {...props}><Icon name="more" className="size-4" /></button>}>
          {(close) => (<>
            <button role="menuitem" className="menu-item" onClick={() => { close(); void run("stash", () => api.stash(repoId)); }} disabled={!status.files.length}>{t("stash")}</button>
            <button role="menuitem" className="menu-item" onClick={() => { close(); void run("pull", () => api.pull(repoId, { rebase: true })); }}>{t("pullRebase")}</button>
            <button role="menuitem" className="menu-item" onClick={() => { close(); void run("refresh", async () => undefined); }}>{t("refresh")}</button>
          </>)}
        </Pop>
      </div>
      {status.operation && (
        <div className="gp-warn" role="alert"><b>{t(`op.${status.operation}`)}</b><span>{status.conflicts > 0 ? t("conflicts", { count: status.conflicts }) : t("opDone")}</span><div className="dg-a"><button className="btn btn-secondary btn-sm" onClick={() => run("abort", () => api.abort(repoId))}>{t("abort")}</button></div></div>
      )}
      <div className="gp-tabs" role="tablist" aria-label={t("title")}>
        {(["changes", "branches", "history"] as Tab[]).map((k) => <button key={k} role="tab" className="gp-tab" aria-selected={tab === k} onClick={() => setTab(k)}>{t(`tab.${k}`)}{k === "changes" && status.files.length > 0 ? ` ${status.files.length}` : ""}</button>)}
      </div>
      <div className="gp-body" role="tabpanel">
        {tab === "changes" && (
          <>
            {pr !== undefined && <PrCard pr={pr} branch={status.branch} onCreate={() => setPrOpen(true)} canCreate={status.ahead === 0 && !!status.upstream} />}
            {!status.files.length ? <div className="gp-empty"><Icon name="check-circle" className="size-6" /><p>{t("clean")}</p><span className="gp-note">{repoName ? t("cleanOn", { repo: repoName }) : null}</span></div> : (
              <>
                <div className="gp-sec"><span>{t("staged", { count: counts.staged })}</span><span className="gp-sp" />{staged.length > 0 && <button className="btn btn-ghost btn-sm" onClick={() => run("stage", () => api.unstage(repoId, staged.map((f) => f.path)))}>{t("unstageAll")}</button>}</div>
                {staged.length ? staged.map((f) => fileRow(f, true)) : <p className="gp-note" style={{ padding: "0 12px 8px" }}>{t("nothingStaged")}</p>}
                <div className="gp-sec"><span>{t("changes", { count: counts.unstaged })}</span><span className="gp-sp" />{unstaged.length > 0 && <button className="btn btn-ghost btn-sm" onClick={() => run("stage", () => api.stage(repoId, unstaged.map((f) => f.path)))}>{t("stageAll")}</button>}</div>
                {unstaged.map((f) => fileRow(f, false))}
              </>
            )}
            <StashList api={api} repoId={repoId} tick={status.files.length} run={run} onDrop={(s) => setConfirm({ kind: "stash-drop", stash: s })} />
          </>
        )}
        {tab === "branches" && <Branches api={api} repoId={repoId} status={status} run={run} onDelete={(b) => setConfirm({ kind: "delete-branch", branch: b })} />}
        {tab === "history" && <History api={api} repoId={repoId} tick={status.ahead} />}
      </div>
      {tab === "changes" && (
        <div className="gp-commit">
          <div className="gp-msg">
            <textarea className="textarea" value={msg} onChange={(e) => setMsg(e.target.value)} rows={2} placeholder={staged.length ? t("messagePlaceholder") : t("stageFirst")} aria-label={t("message")} disabled={!staged.length}
              onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && msg.trim() && staged.length) void run("commit", async () => { await api.commit(repoId, msg.trim()); setMsg(""); }); }} />
            <button className="icon-btn icon-btn-sm gp-ai" aria-label={t("suggest")} title={t("suggest")} disabled={!staged.length || suggesting} onClick={suggest}>{suggesting ? <Spinner className="size-3.5" /> : <Icon name="sparkle" className="size-4" />}</button>
          </div>
          <div className="gp-actions">
            <button className="btn btn-primary" disabled={!staged.length || !msg.trim() || !!busy} onClick={() => run("commit", async () => { await api.commit(repoId, msg.trim()); setMsg(""); })}>{busy === "commit" ? <Spinner className="size-4" /> : null}{t("commit", { count: staged.length })}</button>
          </div>
          {notice && <p className="pp-add-err" role="alert">{notice}</p>}
        </div>
      )}
      <ConfirmDialog confirm={confirm} onClose={() => setConfirm(null)} status={status} onGo={async (c) => {
        setConfirm(null);
        if (c.kind === "discard") await run("discard", () => api.discard(repoId, c.paths));
        else if (c.kind === "force-push") await run("push", () => api.push(repoId, { force: true }));
        else if (c.kind === "delete-branch") await run("branch", () => api.deleteBranch(repoId, c.branch.name, { force: true }));
        else await run("stash", async () => undefined);
      }} />
      <PrDialog open={prOpen} onClose={() => setPrOpen(false)} branch={status.branch} onCreate={(title, body, draft) => run("pr", async () => { setPr(await api.createPullRequest(repoId, { title, body, draft })); setPrOpen(false); })} />
    </section>
  );
}

function PrCard({ pr, branch, onCreate, canCreate }: { pr: PullRequest | null; branch: string; onCreate: () => void; canCreate: boolean }) {
  const t = useT("app.code.git");
  if (!pr) return (
    <div className="gp-pr"><div className="gp-pr-h"><Icon name="external" className="size-4" />{t("noPr", { branch })}</div><button className="btn btn-secondary btn-sm" onClick={onCreate} disabled={!canCreate} title={canCreate ? undefined : t("pushFirst")}>{t("createPr")}</button>{!canCreate && <span className="gp-note">{t("pushFirst")}</span>}</div>
  );
  return (
    <div className="gp-pr">
      <div className="gp-pr-h"><span className={cx("badge", pr.state === "merged" ? "badge-accent" : pr.state === "open" ? "badge-success" : "")}>{t(`pr.${pr.state}`)}</span><span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>#{pr.number} {pr.title}</span></div>
      <div className="dg-a" style={{ justifyContent: "space-between" }}><span className="gp-note">{t(`checks.${pr.checks}`)}</span><a className="btn btn-ghost btn-sm" href={pr.url} target="_blank" rel="noreferrer">{t("viewPr")}</a></div>
    </div>
  );
}

function PrDialog({ open, onClose, branch, onCreate }: { open: boolean; onClose: () => void; branch: string; onCreate: (title: string, body: string, draft: boolean) => void }) {
  const t = useT("app.code.git");
  const [title, setTitle] = useState(""); const [body, setBody] = useState(""); const [draft, setDraft] = useState(false);
  useEffect(() => { if (open) { setTitle(branch.replace(/^lane\//, "").replace(/-/g, " ")); setBody(""); } }, [open, branch]);
  return (
    <Modal open={open} onClose={onClose} title={t("createPr")} size="sm" footer={<><button className="btn btn-ghost" onClick={onClose}>{t("cancel")}</button><button className="btn btn-primary" disabled={!title.trim()} onClick={() => onCreate(title.trim(), body, draft)}>{t("createPr")}</button></>}>
      <div className="pp-add">
        <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} aria-label={t("prTitle")} placeholder={t("prTitle")} />
        <textarea className="textarea" rows={5} value={body} onChange={(e) => setBody(e.target.value)} aria-label={t("prBody")} placeholder={t("prBody")} />
        <label className="gp-note" style={{ display: "flex", gap: 8, alignItems: "center" }}><input type="checkbox" checked={draft} onChange={(e) => setDraft(e.target.checked)} />{t("draft")}</label>
      </div>
    </Modal>
  );
}

function BranchMenu({ api, repoId, current, dirty, onDone, run }: { api: GitApi; repoId: string; current: string; dirty: number; onDone: () => void; run: (l: string, f: () => Promise<unknown>) => Promise<void> }) {
  const t = useT("app.code.git");
  const [branches, setBranches] = useState<GitBranch[] | null>(null);
  const [name, setName] = useState("");
  void onDone; void dirty;
  return (
    <Pop label={t("switchBranch")} className="mp" trigger={({ toggle, props }) => <button className="gp-branch" onClick={() => { toggle(); void api.branches(repoId).then(setBranches); }} {...props}><Icon name="code" className="size-4" /><span>{current}</span><Icon name="chevron-down" className="size-3.5" /></button>}>
      {(close) => (
        <>
          <div style={{ padding: 6 }}><input className="input input-sm" value={name} onChange={(e) => setName(e.target.value)} placeholder={t("findOrCreate")} aria-label={t("findOrCreate")} autoFocus /></div>
          {branches === null ? <p className="menu-note">{t("loading")}</p> : branches.filter((b) => !b.remote && b.name.includes(name)).map((b) => (
            <button key={b.name} role="menuitemradio" aria-checked={b.current} className="menu-item" onClick={() => { close(); if (!b.current) void run("checkout", () => api.checkout(repoId, b.name)); }}>
              <span className="menu-icon">{b.current ? <Icon name="check" className="size-4" /> : null}</span><span style={{ flex: 1 }}>{b.name}</span>{b.worktreeOf && <span className="badge">{t("inWorktree")}</span>}
            </button>
          ))}
          {name.trim() && !branches?.some((b) => b.name === name.trim()) && <button role="menuitem" className="menu-item" onClick={() => { close(); void run("checkout", () => api.checkout(repoId, name.trim(), { create: true, from: current })); }}><span className="menu-icon"><Icon name="plus" className="size-4" /></span>{t("createBranch", { name: name.trim() })}</button>}
        </>
      )}
    </Pop>
  );
}

function Branches({ api, repoId, status, run, onDelete }: { api: GitApi; repoId: string; status: GitStatus; run: (l: string, f: () => Promise<unknown>) => Promise<void>; onDelete: (b: GitBranch) => void }) {
  const t = useT("app.code.git");
  const [list, setList] = useState<GitBranch[] | null>(null);
  useEffect(() => { void api.branches(repoId).then(setList); }, [api, repoId, status.branch]);
  if (!list) return <div className="gp-skel">{[1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-5" />)}</div>;
  return (
    <div>
      {list.map((b) => (
        <div key={b.name} className="gp-br" data-cur={b.current || undefined}>
          <Icon name={b.remote ? "globe" : "code"} className="size-4" /><span className="gp-fname">{b.name}</span>
          {b.ahead > 0 && <span className="gp-num">↑{b.ahead}</span>}{b.behind > 0 && <span className="gp-num">↓{b.behind}</span>}
          <span className="gp-sp" />
          {!b.current && !b.remote && (
            <Pop label={t("branchActions", { name: b.name })} align="end" trigger={({ toggle, props }) => <button className="icon-btn icon-btn-sm" aria-label={t("branchActions", { name: b.name })} onClick={toggle} {...props}><Icon name="more" className="size-4" /></button>}>
              {(close) => (<>
                <button role="menuitem" className="menu-item" onClick={() => { close(); void run("checkout", () => api.checkout(repoId, b.name)); }}>{t("switchTo")}</button>
                <button role="menuitem" className="menu-item" onClick={() => { close(); void run("merge", () => api.merge(repoId, b.name)); }}>{t("mergeInto", { branch: status.branch })}</button>
                <button role="menuitem" className="menu-item" onClick={() => { close(); void run("rebase", () => api.rebase(repoId, b.name)); }}>{t("rebaseOnto", { branch: b.name })}</button>
                <div className="menu-sep" />
                <button role="menuitem" className="menu-item menu-item-danger" onClick={() => { close(); onDelete(b); }}>{t("deleteBranch")}</button>
              </>)}
            </Pop>
          )}
        </div>
      ))}
    </div>
  );
}

function History({ api, repoId, tick }: { api: GitApi; repoId: string; tick: number }) {
  const t = useT("app.code.git");
  const [log, setLog] = useState<GitCommit[] | null>(null);
  useEffect(() => { void api.log(repoId, 50).then(setLog); }, [api, repoId, tick]);
  if (!log) return <div className="gp-skel">{[1, 2, 3].map((i) => <Skeleton key={i} className="h-5" />)}</div>;
  if (!log.length) return <div className="gp-empty"><p>{t("noCommits")}</p></div>;
  return <ul className="gp-log" style={{ listStyle: "none", margin: 0 }}>{log.map((c) => <li key={c.sha}><span className="gp-sha">{c.sha}</span><span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{c.subject}</span><span className="gp-num">{c.author} · {ageLabel(c.at)}</span></li>)}</ul>;
}

function StashList({ api, repoId, tick, run, onDrop }: { api: GitApi; repoId: string; tick: number; run: (l: string, f: () => Promise<unknown>) => Promise<void>; onDrop: (s: GitStash) => void }) {
  const t = useT("app.code.git");
  const [list, setList] = useState<GitStash[]>([]);
  useEffect(() => { void api.stashes(repoId).then(setList, () => setList([])); }, [api, repoId, tick]);
  if (!list.length) return null;
  return (
    <>
      <div className="gp-sec"><span>{t("stashes", { count: list.length })}</span></div>
      {list.map((s) => (
        <div key={s.id} className="gp-file"><Icon name="archive" className="size-4" /><span className="gp-fname">{s.message}</span><span className="gp-num">{ageLabel(s.at)}</span>
          <button className="btn btn-ghost btn-sm" onClick={() => run("stash", () => api.stashApply(repoId, s.id, { drop: true }))}>{t("apply")}</button>
          <button className="icon-btn icon-btn-sm" aria-label={t("dropStash")} onClick={() => onDrop(s)}><Icon name="trash" className="size-3.5" /></button>
        </div>
      ))}
    </>
  );
}

function ConfirmDialog({ confirm, onClose, onGo, status }: { confirm: Confirm | null; onClose: () => void; onGo: (c: Confirm) => void; status: GitStatus }) {
  const t = useT("app.code.git.confirm");
  let title: string = "", lines: ReactNode[] = [], cta = "";
  if (confirm?.kind === "discard") { title = t("discardTitle"); lines = confirm.paths.map((p) => <li key={p}>{p}</li>); cta = t("discard"); }
  if (confirm?.kind === "force-push") { title = t("forceTitle"); lines = [<li key="a">{t("forceBehind", { count: status.behind })}</li>, <li key="b">{t("forceBody", { branch: status.branch })}</li>]; cta = t("force"); }
  if (confirm?.kind === "delete-branch") { title = t("deleteTitle", { name: confirm.branch.name }); lines = [<li key="a">{confirm.branch.ahead > 0 ? t("deleteUnmerged", { count: confirm.branch.ahead }) : t("deleteSafe")}</li>]; cta = t("delete"); }
  if (confirm?.kind === "stash-drop") { title = t("stashTitle"); lines = [<li key="a">{confirm.stash.message}</li>, <li key="b">{t("stashFiles", { count: confirm.stash.files })}</li>]; cta = t("drop"); }
  return (
    <Modal open={!!confirm} onClose={onClose} title={title} size="sm" footer={<><button className="btn btn-ghost" onClick={onClose}>{t("cancel")}</button><button className="btn btn-danger" onClick={() => confirm && onGo(confirm)}>{cta}</button></>}>
      <div className="gp-confirm"><p>{t("lose")}</p><ul>{lines}</ul><p className="gp-note">{t("cannotUndo")}</p></div>
    </Modal>
  );
}
