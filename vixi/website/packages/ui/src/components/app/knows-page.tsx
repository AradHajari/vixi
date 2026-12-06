"use client";
// /app/memory: "What Vixi knows". Memory ($HERMES_HOME/memories) as collapsible sections of editable rows, and Skills
// (the capability tree) as a grid with usage. API: docs/handoffs/knowledge-api-2026-10-29.md. Layout: knows-page.css.
import Link from "../../platform/router";
import { saveBlob } from "../../lib/save-blob";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { Fact, FactSensitivity, MemNode, MemoryOverview, MemorySearchResult } from "@hermes/client";
import { factForYou, factFromYou } from "@hermes/protocol";
import { relativeTime } from "../../lib/format";
import { errorMessage } from "../../lib/hermes";
import { useRouter, useSearchParams } from "../../platform/router";
import { useLocale, useT } from "../i18n/provider";
import { Empty, ErrorBox, Modal, Spinner, cx } from "../ui";
import { PageHeader, useApp } from "./app-root";
import { formatDay } from "./billing-banner";
import { MenuItem, MenuPopover } from "./chat/permission-menu";
import { Icon } from "./icons";
import { MemorySkeleton, SearchField, Section, TabSwitch } from "./knowledge-tree";
import {
  allPaths, exportFileName, findNode, isWithin, narrowToHits, sectionBlocks,
  type Block, type FactMeta,
} from "./knowledge-tree-logic";
import { ReviewModal, ReviewOffer, useMemoryReview } from "./memory-review";
import { ContextMenu, type ContextMenuItem, type ContextMenuPoint } from "./modals";
import { Page, Segmented } from "./page-kit";
import "./knows-page.css";

type Tab = "memory" | "skills";
type RichFact = Fact & FactMeta;

export function KnowsPage() {
  const t = useT("app.knows");
  const sp = useSearchParams();
  const router = useRouter();
  const inUrl: Tab = sp.get("tab") === "skills" ? "skills" : "memory";
  const [tab, setTabState] = useState<Tab>(inUrl);
  // The tab lives in the address (?tab=skills), so a reload, Back and a shared link all open the same one.
  useEffect(() => setTabState(inUrl), [inUrl]);
  const setTab = (v: Tab) => { setTabState(v); router.replace(v === "skills" ? "/app/memory?tab=skills" : "/app/memory", { scroll: false }); };
  return (
    <Page>
      <PageHeader title={t("title")} description={t("description")} />
      <TabSwitch<Tab>
        label={t("sections")} value={tab} onChange={setTab}
        options={[{ value: "memory", label: t("tabs.memory"), icon: "memory" }, { value: "skills", label: t("tabs.skills"), icon: "sparkle" }]}
      />
      <div key={tab} className="vx-fade">{tab === "memory" ? <MemorySection /> : <SkillsSection />}</div>
    </Page>
  );
}

import { HeldDeletes, withoutHeld, type HeldDelete } from "./knows/held-deletes";
import { LoadGate, useLoad } from "./knows/load";
import { AddFact, ArchiveModal, PathPicker, ResetRow } from "./knows/memory-modals";
import { SkillsSection } from "./knows/skills-section";

/* ------------------------------------------------------------------ memory */

type Run = (key: string, fn: () => Promise<unknown>, ok?: string) => Promise<boolean>;
type NodeOp = { kind: "move" | "merge" | "delete"; path: string };

/** What a row needs to edit, move and delete (state lives in MemorySection so one row is in edit at a time). */
interface RowCtl {
  busy: string | null;
  run: Run;
  editing: { path: string; text: string } | null;
  setEditing: (e: { path: string; text: string } | null) => void;
  summaryOf: string | null;
  setSummaryOf: (path: string | null) => void;
  moveFact: (path: string, fact: Fact) => void;
  deleteFact: (path: string, fact: Fact) => void;
  /** Privacy (Normal / Personal / Private) and Keep for good / Make temporary for one fact. */
  openOptions: (path: string, fact: Fact) => void;
  openMenu: (path: string, el: HTMLElement) => void;
  menuPath: string | null;
  titles: Map<string, string>;
}

function MemorySection() {
  const t = useT("app.knows.memory");
  const ux = useT("app.pagesUx");
  const k = useT("app.knows");
  const common = useT("app.common");
  const { client, toast, dismissToast } = useApp();
  const mem = useLoad(() => client.memory());
  const [titles, setTitles] = useState<Map<string, string>>(new Map());
  const [busy, setBusy] = useState<string | null>(null);
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<{ path: string; text: string } | null>(null);
  const [summaryOf, setSummaryOf] = useState<string | null>(null);
  const [movingFact, setMovingFact] = useState<{ path: string; fact: Fact } | null>(null);
  const [nodeOp, setNodeOp] = useState<NodeOp | null>(null);
  const [adding, setAdding] = useState<{ path: string } | null>(null);
  const [menu, setMenu] = useState<{ path: string; at: ContextMenuPoint } | null>(null);
  const [more, setMore] = useState(false);
  const moreRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const search = useMemorySearch();
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [optionsFor, setOptionsFor] = useState<{ path: string; text: string } | null>(null);
  const archived = mem.data?.archived ?? 0;
  const review = useMemoryReview();
  const sw = useT("app.knows.sweep");
  const [reviewOpen, setReviewOpen] = useState(false);
  const locale = useLocale();

  useEffect(() => {
    client.sessions(200).then((ss) => setTitles(new Map(ss.map((s) => [s.id, s.title?.trim() || ""])))).catch(() => { /* titles are a nicety */ });
  }, [client]);

  // Deleted facts whose real delete waits while Undo is on offer (knows/held-deletes.ts): hidden here, untouched on the server.
  const [held, setHeld] = useState<HeldDelete[]>([]);
  const undoToasts = useRef(new Map<string, number>());
  const alive = useRef(true);
  const settle = useRef<(list: HeldDelete[], settled?: { item: HeldDelete; error?: unknown }) => void>(() => undefined);
  const holds = useRef<HeldDeletes | null>(null);
  if (!holds.current) {
    holds.current = new HeldDeletes({
      send: (d, { leaving }) => client.deleteMemoryFact(d.path, d.text, leaving ? { keepalive: true } : undefined),
      changed: (list, settled) => settle.current(list, settled),
      closing: (key) => { const id = undoToasts.current.get(key); undoToasts.current.delete(key); if (id !== undefined) dismissToast(id); },
      waiting: () => !!document.querySelector(".app-toast:hover, .app-toast:focus-within"),
    });
  }
  useEffect(() => {
    const h = holds.current!;
    alive.current = true;
    const leave = () => h.flush();
    const hidden = () => { if (document.visibilityState === "hidden") leave(); };
    document.addEventListener("visibilitychange", hidden);
    window.addEventListener("pagehide", leave);
    return () => { alive.current = false; document.removeEventListener("visibilitychange", hidden); window.removeEventListener("pagehide", leave); leave(); };
  }, []);

  const tree = useMemo(() => withoutHeld(mem.data?.tree ?? [], held), [mem.data, held]);
  const paths = useMemo(() => allPaths(tree), [tree]);
  const searching = !!search.q.trim() && (search.hits !== null || search.failed);
  // Archived hits are not in the tree: they get their own rows (opening the archive), never a whole node.
  const liveHits = useMemo(() => search.hits?.filter((h) => !h.archived) ?? null, [search.hits]);
  const archivedHits = useMemo(() => (searching ? search.hits?.filter((h) => h.archived) ?? [] : []), [searching, search.hits]);
  const shown = useMemo(() => (searching && liveHits ? narrowToHits(tree, liveHits) : tree), [searching, liveHits, tree]);
  // Read from the tree each render, so the options dialog shows what the last change left.
  const optionsFact = optionsFor ? findNode(tree, optionsFor.path)?.facts.find((f) => f.text === optionsFor.text) ?? null : null;
  const opNode = findNode(tree, nodeOp?.path);

  /** Runs a change, then re-reads the tree (counts and children move with it). */
  const run: Run = async (key, fn, ok) => {
    setBusy(key);
    try { await fn(); if (ok) toast(ok, "success"); await Promise.all([mem.reload(true), search.refresh()]); return true; }
    catch (e) { toast(errorMessage(e), "error"); return false; }
    finally { setBusy(null); }
  };
  // The answer to a held delete: the list is read again before the fact is un-hidden, so it never flickers back.
  settle.current = (list, settled) => {
    if (!alive.current) return;
    if (!settled) { setHeld(list); return; }
    if (settled.error) { toast(errorMessage(settled.error), "error"); setHeld(list); return; }
    void Promise.all([mem.reload(true), search.refresh()]).finally(() => { if (alive.current) setHeld(list); });
  };
  // Delete hides the fact and offers Undo for 8 s; Undo only shows it again (nothing was deleted, so nothing is lost).
  const deleteFact = (path: string, fact: Fact) => {
    const h = holds.current!;
    const key = h.hold({ path, text: fact.text });
    undoToasts.current.set(key, toast(t("factDeleted"), "success", { ms: 8000, action: { label: ux("undo"), onClick: () => { undoToasts.current.delete(key); if (h.undo(key)) { toast(ux("restored"), "success"); reveal(path); } } } }));
  };
  const reveal = (path: string) => setClosed((c) => { const top = path.split("/")[0]!; if (!c.has(top)) return c; const n = new Set(c); n.delete(top); return n; });

  const doExport = async (format: "md" | "json") => {
    setBusy(`export-${format}`);
    try {
      const res = await client.exportMemory(format);
      await saveBlob(exportFileName(res.headers.get("content-disposition"), format), await res.blob());
    } catch (e) { toast(errorMessage(e), "error"); }
    finally { setBusy(null); }
  };
  const doImport = async (file: File) => {
    let data: unknown;
    try { data = JSON.parse(await file.text()); } catch { toast(t("importBad"), "error"); return; }
    setBusy("import");
    try {
      const r = await client.importMemory(data);
      toast(t("imported", { facts: r.facts, skills: r.skills }), "success");
      await mem.reload(true);
    } catch (e) { toast(errorMessage(e), "error"); }
    finally { setBusy(null); }
  };
  const closeMore = useCallback((o?: { refocus?: boolean }) => { setMore(false); if (o?.refocus) moreRef.current?.querySelector("button")?.focus(); }, []);
  const pick = (fn: () => void) => () => { setMore(false); fn(); };

  const ctl: RowCtl = {
    busy, run, editing, setEditing, summaryOf, setSummaryOf, titles, menuPath: menu?.path ?? null,
    moveFact: (path, fact) => setMovingFact({ path, fact }),
    deleteFact,
    openOptions: (path, fact) => setOptionsFor({ path, text: fact.text }),
    openMenu: (path, el) => { const r = el.getBoundingClientRect(); setMenu({ path, at: { x: r.right - 208, y: r.bottom + 4 } }); },
  };
  const menuNode = findNode(tree, menu?.path);
  const menuItems: ContextMenuItem[] = menu ? [
    { id: "add", label: t("addFact"), icon: <Icon name="plus" className="size-4" />, testid: "node-add", onSelect: () => setAdding({ path: menu.path }) },
    { id: "summary", label: menuNode?.summary ? t("editSummary") : t("addSummary"), icon: <Icon name="edit" className="size-4" />, testid: "node-summary", onSelect: () => { reveal(menu.path); setEditing(null); setSummaryOf(menu.path); } },
    { id: "move", label: t("moveNode"), icon: <Icon name="folder" className="size-4" />, testid: "node-move", onSelect: () => setNodeOp({ kind: "move", path: menu.path }) },
    { id: "merge", label: t("merge"), icon: <Icon name="external" className="size-4" />, testid: "node-merge", onSelect: () => setNodeOp({ kind: "merge", path: menu.path }) },
    { id: "delete", label: common("delete"), icon: <Icon name="trash" className="size-4" />, testid: "node-delete", danger: true, onSelect: () => setNodeOp({ kind: "delete", path: menu.path }) },
  ] : [];

  return (
    <div data-testid="knows-memory">
      <div className="kn-bar">
        <SearchField id="memory-search" value={search.q} onChange={search.setQ} label={t("search")} placeholder={t("searchPlaceholder")} clearLabel={k("clearSearch")} testId="memory-search" />
        <button type="button" className="icon-btn" aria-label={t("addFact")} title={t("addFact")} disabled={!mem.data} onClick={() => setAdding({ path: "" })} data-testid="memory-add">
          <Icon name="plus" />
        </button>
        {archived > 0 && (
          <button type="button" className="chip" onClick={() => setArchiveOpen(true)} data-testid="memory-archive-open" title={t("archiveBody")} aria-label={`${t("archive")}: ${archived}`}>
            <Icon name="archive" /><span className="kn-chip-label">{t("archive")}</span><span className="kn-chip-count">{archived}</span>
          </button>
        )}
        <div ref={moreRef} className="kn-more">
          <button type="button" className="icon-btn" aria-haspopup="menu" aria-expanded={more} aria-label={common("more")} disabled={!!busy && !more} onClick={() => setMore((o) => !o)} data-testid="memory-more">
            {busy?.startsWith("export") || busy === "import" ? <Spinner /> : <Icon name="more" />}
          </button>
          <MenuPopover open={more} onClose={closeMore} anchor={moreRef} label={common("more")} align="end" className="kn-menu">
            <MenuItem icon={<Icon name="file-text" className="size-[18px]" />} onSelect={pick(() => void doExport("md"))} testid="export-md">{t("exportMd")}</MenuItem>
            <MenuItem icon={<Icon name="download" className="size-[18px]" />} onSelect={pick(() => void doExport("json"))} testid="export-json">{t("exportJson")}</MenuItem>
            <div className="menu-sep" role="separator" />
            <MenuItem icon={<Icon name="upload" className="size-[18px]" />} hint={t("importHint")} onSelect={pick(() => fileRef.current?.click())} testid="import">{t("import")}</MenuItem>
            {review.status && (<>
              <div className="menu-sep" role="separator" />
              <MenuItem icon={<Icon name="sparkle" className="size-[18px]" />} hint={review.status.last_run ? sw("lastRun", { date: formatDay(review.status.last_run, locale) }) : sw("menuHint")} onSelect={pick(() => setReviewOpen(true))} testid="review-menu">{sw("menu")}</MenuItem>
            </>)}
          </MenuPopover>
        </div>
        <input ref={fileRef} type="file" accept="application/json,.json" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void doImport(f); }} />
      </div>

      <ReviewOffer review={review} onOpen={() => setReviewOpen(true)} />

      {mem.data?.undo && <UndoBanner undo={mem.data.undo} onUndo={() => run("undo", () => client.undoMemoryReset(mem.data!.undo!.id), t("undone"))} busy={busy === "undo"} />}

      <LoadGate load={mem} skeleton={<MemorySkeleton label={k("loading")} />}>
        {searching && search.failed ? (
          <ErrorBox onRetry={() => void search.refresh()}>{k("searchError")}</ErrorBox>
        ) : shown.length === 0 && !archivedHits.length ? (
          searching ? (
            <div data-testid="memory-search-results">
              <Empty icon={<Icon name="search" />} title={k("noMatch", { q: search.q.trim() })} action={<button type="button" className="btn btn-secondary btn-sm" onClick={() => search.setQ("")}>{k("clearSearch")}</button>}>{t("noResults")}</Empty>
            </div>
          ) : (
            <Empty icon={<Icon name="memory" />} title={t("emptyTitle")} action={<button type="button" className="btn btn-secondary btn-sm" onClick={() => setAdding({ path: "" })}>{t("addFact")}</button>}>{t("empty")}</Empty>
          )
        ) : (
          <div className="kn-list vx-stagger" key={searching ? "hits" : "all"} data-testid={searching ? "memory-search-results" : "memory-tree"}>
            {archivedHits.length > 0 && (
              <div className="card kn-archived-hits" data-testid="search-archived-hits">
                {archivedHits.map((h, i) => (
                  <button key={`${h.path}-${i}`} type="button" className="group-row kn-row kn-hit" onClick={() => setArchiveOpen(true)}>
                    <span className="kn-row-main">
                      <span dir="auto" className="kn-fact">{factForYou(h.text)}</span>
                      <span className="kn-meta"><bdi dir="ltr">{h.path}</bdi><span className="badge" data-testid="search-archived"><Icon name="archive" />{t("archivedTag")}</span></span>
                    </span>
                  </button>
                ))}
              </div>
            )}
            {shown.map((root) => (
              <Section
                key={root.path} path={root.path} title={root.name} open={searching || !closed.has(root.path)}
                onToggle={() => setClosed((c) => { const n = new Set(c); if (n.has(root.path)) n.delete(root.path); else n.add(root.path); return n; })}
                badge={root.count > 0 ? <span className="badge">{root.count}</span> : null}
                actions={<NodeMenuButton node={root} ctl={ctl} />}
              >
                {sectionBlocks(root, (n) => !!n.summary || n.facts.length > 0 || ctl.summaryOf === n.path).map((b) => <NodeBlock key={b.node.path} block={b} ctl={ctl} />)}
              </Section>
            ))}
          </div>
        )}
      </LoadGate>

      {mem.data && tree.length > 0 && <ResetRow onReset={async (scope) => { const ok = await run("reset", () => client.resetMemory(scope), t("resetDone")); if (ok) { setEditing(null); setSummaryOf(null); } return ok; }} />}

      <ReviewModal open={reviewOpen} onClose={() => setReviewOpen(false)} review={review} onApplied={() => { void mem.reload(true); void search.refresh(); }} />
      <ArchiveModal open={archiveOpen} onClose={() => setArchiveOpen(false)} onChanged={() => void mem.reload(true)} onRestored={reveal} />
      <FactOptions path={optionsFor?.path ?? ""} fact={optionsFact} busy={busy === "meta"} run={run} onClose={() => setOptionsFor(null)} />
      <ContextMenu at={menu?.at ?? null} items={menuItems} label={menuNode ? t("nodeMore", { name: menuNode.name }) : common("more")} onClose={() => setMenu(null)} />
      <AddFact open={!!adding} initialPath={adding?.path ?? ""} paths={paths} run={run} onClose={() => setAdding(null)} onAdded={reveal} />
      <PathPicker
        open={!!movingFact} onClose={() => setMovingFact(null)} title={t("moveFactTitle")} description={movingFact ? <bdi>{factForYou(movingFact.fact.text)}</bdi> : undefined}
        options={paths.filter((p) => p !== movingFact?.path)} allowNew initial=""
        onPick={async (to) => { const m = movingFact!; if (await run("fact", () => client.moveMemoryFact(m.path, m.fact.text, to), t("moved", { path: to }))) { setMovingFact(null); setEditing(null); reveal(to); } }}
      />
      <PathPicker
        open={nodeOp?.kind === "move"} onClose={() => setNodeOp(null)} title={t("moveNodeTitle", { name: opNode?.name ?? "" })} description={t("moveNodeHint")}
        options={paths.filter((p) => !nodeOp || !isWithin(p, nodeOp.path))} allowNew initial={nodeOp?.path ?? ""}
        onPick={async (to) => { const from = nodeOp!.path; if (to === from) { setNodeOp(null); return; } if (await run("node", () => client.moveMemoryNode(from, to), t("moved", { path: to }))) { setNodeOp(null); reveal(to); } }}
      />
      <PathPicker
        open={nodeOp?.kind === "merge"} onClose={() => setNodeOp(null)} title={t("mergeTitle", { name: opNode?.name ?? "" })} description={t("mergeHint", { name: opNode?.name ?? "" })}
        options={paths.filter((p) => !nodeOp || !isWithin(p, nodeOp.path))} allowNew={false} initial=""
        onPick={async (into) => { const from = nodeOp!.path; if (await run("node", () => client.mergeMemoryNode(from, into), t("merged", { path: into }))) { setNodeOp(null); reveal(into); } }}
      />
      <Modal
        open={nodeOp?.kind === "delete"} size="sm" onClose={() => setNodeOp(null)} title={t("deleteNodeTitle", { name: opNode?.name ?? "" })}
        description={opNode?.children.length ? t("deleteNodeTree", { count: opNode.count }) : t("deleteNodeBody", { count: opNode?.count ?? 0 })}
        footer={<>
          <button type="button" className="btn btn-ghost" onClick={() => setNodeOp(null)}>{common("cancel")}</button>
          <button type="button" className="btn btn-danger" disabled={busy === "node"} data-testid="node-delete-confirm" onClick={async () => {
            const path = nodeOp!.path;
            if (await run("node", () => client.deleteMemoryNode(path), t("nodeDeleted"))) setNodeOp(null);
          }}>{busy === "node" && <Spinner />}{common("delete")}</button>
        </>}
      />
    </div>
  );
}

/** The search box state: asks the instance 300 ms after typing stops; `hits` stays null until the first answer. */
function useMemorySearch() {
  const { client } = useApp();
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<MemorySearchResult[] | null>(null);
  const [failed, setFailed] = useState(false);
  const gen = useRef(0);
  const ask = useCallback(async (query: string) => {
    const g = ++gen.current;
    if (!query) { setHits(null); setFailed(false); return; }
    try { const r = await client.memorySearch(query); if (g === gen.current) { setHits(r.results ?? []); setFailed(false); } }
    catch { if (g === gen.current) setFailed(true); }
  }, [client]);
  useEffect(() => {
    const query = q.trim();
    if (!query) { void ask(""); return; }
    const timer = setTimeout(() => void ask(query), 300);
    return () => clearTimeout(timer);
  }, [q, ask]);
  const qRef = useRef(q);
  qRef.current = q;
  const refresh = useCallback(() => ask(qRef.current.trim()), [ask]);
  return { q, setQ, hits, failed, refresh };
}

function NodeMenuButton({ node, ctl }: { node: MemNode; ctl: RowCtl }) {
  const t = useT("app.knows.memory");
  return (
    <button
      type="button" className="icon-btn icon-btn-sm" aria-haspopup="menu" aria-expanded={ctl.menuPath === node.path} aria-label={t("nodeMore", { name: node.name })}
      data-testid="node-more" onClick={(e) => ctl.openMenu(node.path, e.currentTarget)}
    ><Icon name="more" /></button>
  );
}

/** One place in memory inside its section: an optional sub-heading (nested places), its summary and its facts. */
function NodeBlock({ block, ctl }: { block: Block<MemNode>; ctl: RowCtl }) {
  const t = useT("app.knows.memory");
  const common = useT("app.common");
  const { client } = useApp();
  const { node, crumb } = block;
  const editSummary = ctl.summaryOf === node.path;
  return (
    <div className="kn-node" data-testid="memory-node" data-path={node.path}>
      {crumb && (
        <div className="group-row kn-sub">
          <span dir="auto" className="kn-sub-title" title={node.path} data-testid="memory-node-path">{crumb}</span>
          <NodeMenuButton node={node} ctl={ctl} />
        </div>
      )}
      {editSummary ? (
        <div className="group-row kn-row">
          <Editor
            initial={node.summary} label={t("summary")} testId="summary-input" saving={ctl.busy === "summary"} onCancel={() => ctl.setSummaryOf(null)}
            onSave={async (next) => { if (next === node.summary || await ctl.run("summary", () => client.setMemorySummary(node.path, next), common("saved"))) ctl.setSummaryOf(null); }}
          />
        </div>
      ) : node.summary ? (
        <div className="group-row kn-row">
          <p dir="auto" className="kn-summary">{node.summary}</p>
          <div className="kn-actions">
            <button type="button" className="icon-btn icon-btn-sm" aria-label={t("editSummary")} title={t("editSummary")} data-testid="summary-edit" onClick={() => { ctl.setEditing(null); ctl.setSummaryOf(node.path); }}><Icon name="edit" /></button>
          </div>
        </div>
      ) : null}
      {!crumb && !node.summary && !editSummary && node.facts.length === 0 && node.children.length === 0 && <div className="group-row kn-row"><p className="group-detail">{t("noFacts")}</p></div>}
      {node.facts.length > 0 && (
        <ul data-testid="memory-facts">
          {node.facts.map((f, i) => <FactRow key={`${i}-${f.text}`} path={node.path} fact={f} ctl={ctl} />)}
        </ul>
      )}
    </div>
  );
}

function FactRow({ path, fact, ctl }: { path: string; fact: RichFact; ctl: RowCtl }) {
  const t = useT("app.knows.memory");
  const common = useT("app.common");
  const { client } = useApp();
  const editing = ctl.editing?.path === path && ctl.editing.text === fact.text;
  // Shown to the user as "You …"; an edit goes back in the first person (memory-wording.ts). fact.text stays the id.
  const shown = factForYou(fact.text);
  if (editing) {
    return (
      <li className="group-row kn-row">
        <Editor
          initial={shown} label={t("editFact")} testId="fact-input" saving={ctl.busy === "fact"} onCancel={() => ctl.setEditing(null)} enterSaves
          onSave={async (next) => { if (!next || next === shown || next === fact.text || await ctl.run("fact", () => client.editMemoryFact(path, fact.text, factFromYou(next)), common("saved"))) ctl.setEditing(null); }}
          extra={<button type="button" className="btn btn-ghost btn-sm kn-edit-extra" onClick={() => ctl.moveFact(path, fact)} data-testid="fact-move">{t("moveFact")}</button>}
        />
      </li>
    );
  }
  return (
    <li className="group-row kn-row">
      <div className="kn-row-main">
        <p dir="auto" className="kn-fact">{shown}</p>
        <div className="kn-meta">
          <span><FactSource fact={fact} titles={ctl.titles} /></span>
          <FactMarks fact={fact} />
        </div>
      </div>
      <div className="kn-actions">
        <button type="button" className="icon-btn icon-btn-sm" aria-label={t("editFact")} title={t("editFact")} data-testid="fact-edit" onClick={() => { ctl.setSummaryOf(null); ctl.setEditing({ path, text: fact.text }); }}><Icon name="edit" /></button>
        <button type="button" className="icon-btn icon-btn-sm" aria-label={t("factOptions")} title={t("factOptions")} data-testid="fact-options" onClick={() => ctl.openOptions(path, fact)}><Icon name="lock" /></button>
        <button type="button" className="icon-btn icon-btn-sm kn-danger" aria-label={t("deleteFact")} title={t("deleteFact")} data-testid="fact-delete" disabled={ctl.busy === "fact"} onClick={() => ctl.deleteFact(path, fact)}><Icon name="trash" /></button>
      </div>
    </li>
  );
}

/** The in-place editor of a row: the text becomes a field, Save / Cancel sit under it (⌘↵ saves, Esc cancels).
 *  `enterSaves`: a one-sentence field (a fact) also saves on plain Enter; Shift+Enter still makes a new line. */
function Editor({ initial, label, testId, saving, onSave, onCancel, extra, enterSaves }: {
  initial: string; label: string; testId: string; saving: boolean; onSave: (next: string) => void | Promise<void>; onCancel: () => void; extra?: ReactNode; enterSaves?: boolean;
}) {
  const common = useT("app.common");
  const [draft, setDraft] = useState(initial);
  const submit = (e?: FormEvent) => { e?.preventDefault(); void onSave(draft.trim()); };
  return (
    <form className="kn-edit vx-fade" onSubmit={submit}>
      <textarea
        dir="auto" className="textarea" rows={Math.min(8, Math.max(2, Math.ceil(draft.length / 64)))} value={draft} autoFocus aria-label={label} data-testid={testId}
        onChange={(e) => setDraft(e.target.value)} onFocus={(e) => e.currentTarget.setSelectionRange(draft.length, draft.length)}
        onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onCancel(); } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey || (enterSaves && !e.shiftKey && !e.nativeEvent.isComposing))) { e.preventDefault(); submit(); } }}
      />
      <div className="kn-edit-bar">
        <button type="submit" className="btn btn-primary btn-sm" disabled={saving}>{saving && <Spinner />}{common("save")}</button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onCancel}>{common("cancel")}</button>
        {extra}
      </div>
    </form>
  );
}

function FactSource({ fact, titles }: { fact: RichFact; titles: Map<string, string> }) {
  const t = useT("app.knows.memory");
  const locale = useLocale();
  // A bare "2026-10-29" parses as UTC midnight (the day before, west of UTC): read it as local noon.
  const date = fact.date ? formatDay(/^\d{4}-\d{2}-\d{2}$/.test(fact.date) ? `${fact.date}T12:00:00` : fact.date, locale) : "";
  const src = fact.source;
  let where: ReactNode = null;
  if (src === "user") where = t("addedByYou");
  else if (src === "import") where = t("fromImport");
  else if (src) {
    const title = titles.get(src) || t("aChat");
    where = t.rich("learnedIn", { link: <Link href={`/app?s=${encodeURIComponent(src)}`} className="link"><bdi>{title}</bdi></Link> });
  }
  return <>{date}{date && where ? " · " : ""}{where}</>;
}

/** A bare "2026-10-29" parses as UTC midnight (the day before, west of UTC): read it as local noon. */
const dayLabel = (day: string, locale: Parameters<typeof formatDay>[1]) => formatDay(/^\d{4}-\d{2}-\d{2}$/.test(day) ? `${day}T12:00:00` : day, locale);
const todayIso = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

/** The marks beside a fact's source: Personal, Private, Temporary (with its day). Nothing for an ordinary fact Vixi keeps. */
function FactMarks({ fact }: { fact: Fact }) {
  const t = useT("app.knows.memory");
  const locale = useLocale();
  const isPrivate = fact.sensitivity === "sensitive";
  const temporary = fact.tier === "short";
  const past = !!fact.expired || (!!fact.until && fact.until < todayIso());
  return (
    <>
      {fact.sensitivity === "personal" && <span className="badge" title={t("personalHint")}>{t("personal")}</span>}
      {isPrivate && <span className="badge" title={t("privateHint")} data-testid="fact-private"><Icon name="lock" />{t("private")}<span className="sr-only">. {t("privateHint")}</span></span>}
      {temporary && (
        <span className={cx("badge", past && "kn-past")} title={t("temporaryHint")} data-testid="fact-temporary-mark" data-past={past || undefined}>
          <Icon name="clock" />{fact.until ? t(past ? "temporaryPast" : "temporaryUntil", { date: dayLabel(fact.until, locale) }) : t("temporary")}
        </span>
      )}
    </>
  );
}

/** Privacy and keeping for one fact (memory v2): Normal / Personal / Private, and Keep for good / Make temporary. */
function FactOptions({ path, fact, busy, run, onClose }: { path: string; fact: Fact | null; busy: boolean; run: Run; onClose: () => void }) {
  const t = useT("app.knows.memory");
  const common = useT("app.common");
  const { client } = useApp();
  const privacy: FactSensitivity = fact?.sensitivity ?? "normal";
  const temporary = fact?.tier === "short";
  const setMeta = (meta: { sensitivity?: FactSensitivity; keep?: boolean }, ok: string) => fact && run("meta", () => client.setMemoryFactMeta(path, fact.text, meta), ok);
  return (
    <Modal open={!!fact} size="sm" onClose={onClose} title={t("factOptions")} description={fact ? <bdi>{factForYou(fact.text)}</bdi> : undefined}>
      {fact && (
        <div className="kn-form" data-testid="fact-options-sheet">
          <div>
            <p className="label">{t("privacy")}</p>
            <Segmented<FactSensitivity>
              label={t("privacy")} value={privacy} hug={false}
              onChange={(v) => { if (v !== privacy && !busy) void setMeta({ sensitivity: v }, common("saved")); }}
              options={[{ value: "normal", label: t("privacyNormal") }, { value: "personal", label: t("privacyPersonal") }, { value: "sensitive", label: t("private") }]}
            />
            <p className="field-help">{t("privateOption")}</p>
          </div>
          <div>
            <p className="label">{t("keeping")}</p>
            {privacy === "sensitive" ? (
              <p className="field-help !mt-0">{t("privateKept")}</p>
            ) : (
              <div className="kn-keep">
                <p className="field-help !mt-0">{temporary ? t("temporaryHint") : t("keptHint")}</p>
                <button type="button" className="btn btn-secondary btn-sm" disabled={busy} data-testid={temporary ? "fact-keep" : "fact-temporary"}
                  onClick={() => void setMeta({ keep: temporary }, temporary ? t("keptToast") : t("temporaryToast"))}>
                  {busy && <Spinner />}{temporary ? t("keep") : t("makeTemporary")}
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
}

/** Facts that left the live memory by themselves: read them, bring one back, or delete it for good. */
function UndoBanner({ undo, onUndo, busy }: { undo: NonNullable<MemoryOverview["undo"]>; onUndo: () => void; busy: boolean }) {
  const t = useT("app.knows.memory");
  const locale = useLocale();
  return (
    <div role="status" className="card kn-undo vx-rise" data-testid="undo-banner">
      <Icon name="info" className="kn-undo-icon" />
      <span className="kn-undo-text">{t("undoBanner", { when: relativeTime(undo.at) })}</span>
      <button type="button" className="btn btn-secondary btn-sm" onClick={onUndo} disabled={busy} data-testid="undo-reset">
        {busy && <Spinner />}{t("undoButton", { date: formatDay(undo.expires, locale) })}
      </button>
    </div>
  );
}

/** Add something for Vixi to remember: in an existing place or a new path. */
