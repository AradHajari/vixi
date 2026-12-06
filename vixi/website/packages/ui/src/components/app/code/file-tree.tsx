"use client";
// File tree: virtualized, lazy per folder, find-as-you-type, change dots from git status.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useT } from "../../i18n/provider";
import { Icon } from "../icons";
import { Skeleton } from "../../ui";
import { fuzzy } from "./logic";
import { VirtualList } from "./virtual-list";
import type { GitApi, TreeEntry } from "./types";
import "./code.css";

interface Node { e: TreeEntry; depth: number }
export function FileTree({ api, repoId, onOpen, activePath }: { api: GitApi; repoId: string; onOpen: (path: string) => void; activePath?: string | null }) {
  const t = useT("app.code.files");
  const [dirs, setDirs] = useState<Record<string, TreeEntry[] | "loading" | "error">>({});
  const [open, setOpen] = useState<Set<string>>(() => new Set([""]));
  const [q, setQ] = useState("");
  const inflight = useRef(new Set<string>());
  const load = useCallback((dir: string) => {
    if (inflight.current.has(dir)) return; inflight.current.add(dir);
    setDirs((d) => ({ ...d, [dir]: "loading" }));
    api.tree(repoId, dir).then((r) => setDirs((d) => ({ ...d, [dir]: r })), () => setDirs((d) => ({ ...d, [dir]: "error" }))).finally(() => inflight.current.delete(dir));
  }, [api, repoId]);
  useEffect(() => { load(""); }, [load]);
  const nodes = useMemo(() => {
    const out: Node[] = [];
    const walk = (dir: string, depth: number) => {
      const list = dirs[dir];
      if (!Array.isArray(list)) return;
      for (const e of [...list].sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name))) {
        out.push({ e, depth });
        if (e.dir && open.has(e.path)) walk(e.path, depth + 1);
      }
    };
    walk("", 0);
    return q.trim() ? out.filter((n) => !n.e.dir && fuzzy(q, n.e.path)) : out;
  }, [dirs, open, q]);
  const rootState = dirs[""];
  return (
    <div className="ft">
      <div className="ft-find"><input className="input input-sm" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("find")} aria-label={t("find")} /></div>
      {rootState === undefined || rootState === "loading" ? <div className="gp-skel">{[1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="h-4" />)}</div>
        : rootState === "error" ? <div className="gp-empty" role="alert"><p>{t("failed")}</p><button className="btn btn-secondary btn-sm" onClick={() => { inflight.current.clear(); load(""); }}>{t("retry")}</button></div>
        : !nodes.length ? <div className="gp-empty"><p>{q ? t("noMatch") : t("empty")}</p></div>
        : <VirtualList className="ft-list" items={nodes} height={() => 26} label={t("title")} listRole="tree" render={(n) => (
          <button className="ft-row" role="treeitem" aria-selected={activePath === n.e.path} aria-expanded={n.e.dir ? open.has(n.e.path) : undefined} style={{ paddingInlineStart: 12 + n.depth * 14 }}
            onClick={() => { if (n.e.dir) { setOpen((s) => { const x = new Set(s); if (x.has(n.e.path)) x.delete(n.e.path); else { x.add(n.e.path); if (!dirs[n.e.path]) load(n.e.path); } return x; }); } else onOpen(n.e.path); }}>
            {n.e.dir ? <Icon name={open.has(n.e.path) ? "chevron-down" : "chevron-right"} /> : <Icon name="file" />}
            <span className="ft-n">{q ? n.e.path : n.e.name}</span>{n.e.change && <i className="ft-ch" data-c={n.e.change} aria-label={n.e.change} />}
          </button>
        )} />}
    </div>
  );
}
