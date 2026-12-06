"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type RefObject } from "react";
import { Icon, type IconName } from "@/components/marketing/icons";
import { cx } from "@/lib/cx";
import { Glyph } from "./docs-icons";

export type NavModel = {
  /** `lazy`: the group's links render only while it is open (the long reference sections). */
  groups: Array<{ title: string; icon: IconName; lazy?: boolean; pages: Array<{ href: string; label: string }> }>;
  /** Search entries: pages and their sections. */
  index: Array<{ href: string; title: string; where: string; text: string }>;
  /** More search entries (the reference pages), fetched as JSON the first time the search opens. */
  moreIndexUrl?: string;
  ui: {
    docs: string; searchDocs: string; searchLabel: string; close: string; noResults: string; results: string;
    openMenu: string; closeMenu: string; menu: string; page: string; keysMove: string; keysOpen: string; keysClose: string;
  };
};

/** Any element can open the search with this event (the index page's search box does). */
export const OPEN_SEARCH = "docs:search";

const closeOnBackdrop = (e: MouseEvent<HTMLDialogElement>) => { if (e.target === e.currentTarget) e.currentTarget.close(); };
const norm = (p: string) => p.replace(/\/$/, "") || "/";

function NavList({ model, path, onPick, touch = false }: { model: NavModel; path: string; onPick?: () => void; touch?: boolean }) {
  const currentGroup = model.groups.findIndex((g) => g.pages.some((p) => p.href === path));
  const [open, setOpen] = useState<Set<number>>(() => new Set());
  return (
    <nav aria-label={model.ui.docs}>
      <ul className="space-y-0.5">
        {model.groups.map((g, i) => {
          const id = `docs-group-${i}${touch ? "-m" : ""}`;
          const shown = open.has(i) || (i === currentGroup && !open.has(-1 - i));
          return (
            <li key={g.title}>
              <button type="button" aria-expanded={shown} aria-controls={id}
                onClick={() => setOpen((s) => { const n = new Set(s); if (shown) { n.delete(i); n.add(-1 - i); } else { n.add(i); n.delete(-1 - i); } return n; })}
                className={cx("group flex w-full items-center gap-2.5 rounded-[10px] px-2.5 text-start text-[13.5px] font-medium transition-colors hover:bg-mist",
                  touch ? "min-h-11" : "min-h-9", i === currentGroup ? "text-ink" : "text-ink/80 hover:text-ink")}>
                <span className={cx("grid size-6 place-items-center rounded-[7px] border", i === currentGroup ? "border-transparent bg-fill text-fill-fg" : "border-line bg-paper text-muted")}>
                  <Icon name={g.icon} className="size-3.5" />
                </span>
                <span className="min-w-0 flex-1 truncate">{g.title}</span>
                <Glyph name="chevron" className={cx("size-3.5 text-faint transition-transform duration-200", shown && "rotate-90")} />
              </button>
              <ul id={id} hidden={!shown} className="mb-2 ms-[21px] mt-0.5 border-s border-line ps-2">
                {(g.lazy && !shown ? [] : g.pages).map((p) => {
                  const on = p.href === path;
                  return (
                    <li key={p.href}>
                      <Link href={p.href} onClick={onPick} aria-current={on ? "page" : undefined}
                        className={cx("relative flex items-center rounded-[8px] px-2.5 text-[13.5px] transition-colors",
                          touch ? "min-h-11" : "min-h-[32px]",
                          on ? "bg-mist font-medium text-ink before:absolute before:-start-[9px] before:inset-y-1.5 before:w-0.5 before:rounded-full before:bg-iris" : "text-muted hover:bg-mist/70 hover:text-ink")}>
                        <span className="truncate">{p.label}</span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

function Search({ model, dialog }: { model: NavModel; dialog: RefObject<HTMLDialogElement | null> }) {
  const [q, setQ] = useState("");
  const [at, setAt] = useState(0);
  const list = useRef<HTMLUListElement>(null);
  const { ui } = model;
  const [more, setMore] = useState<NavModel["index"]>([]);
  useEffect(() => {
    const el = dialog.current;
    if (!el || !model.moreIndexUrl) return;
    let loaded = false;
    const load = () => {
      if (loaded) return;
      loaded = true;
      fetch(model.moreIndexUrl!).then((r) => (r.ok ? r.json() : [])).then((rows: NavModel["index"]) => setMore(rows)).catch(() => { loaded = false; });
    };
    // A dialog fires no "open" event: watch its open attribute.
    const watch = new MutationObserver(() => { if (el.open) load(); });
    watch.observe(el, { attributes: true, attributeFilter: ["open"] });
    return () => watch.disconnect();
  }, [dialog, model.moreIndexUrl]);
  const index = useMemo(() => (more.length ? [...model.index, ...more] : model.index), [model.index, more]);
  const hits = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return index.filter((e) => e.where === ui.page);
    const inTitle = (e: (typeof index)[number]) => (words.every((w) => e.title.toLowerCase().includes(w)) ? 0 : 1);
    return index.filter((e) => words.every((w) => e.text.includes(w))).sort((a, b) => inTitle(a) - inTitle(b)).slice(0, 20);
  }, [q, index, ui.page]);
  useEffect(() => { list.current?.children[at]?.scrollIntoView({ block: "nearest" }); }, [at]);
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (hits.length) setAt((n) => (n + (e.key === "ArrowDown" ? 1 : -1) + hits.length) % hits.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      list.current?.children[at]?.querySelector("a")?.click();
    }
  };
  return (
    <dialog ref={dialog} aria-label={ui.searchLabel} onClick={closeOnBackdrop} onClose={() => { setQ(""); setAt(0); }}
      className="docs-search mx-auto mt-[10vh] w-[min(620px,calc(100vw-24px))] overflow-hidden rounded-[18px] border border-line bg-paper p-0 text-ink shadow-2xl backdrop:bg-black/50">
      <div className="flex max-h-[70vh] flex-col">
        <div className="flex items-center gap-3 border-b border-line pe-2 ps-4">
          <Glyph name="search" className="size-[18px] text-muted" />
          <input autoFocus type="text" value={q} placeholder={ui.searchDocs} aria-label={ui.searchLabel} role="combobox" aria-expanded aria-controls="docs-hits"
            aria-activedescendant={hits[at] ? `docs-hit-${at}` : undefined} autoComplete="off"
            onChange={(e) => { setQ(e.target.value); setAt(0); }} onKeyDown={onKey}
            className="min-h-14 min-w-0 flex-1 bg-transparent text-[16px] text-ink outline-none placeholder:text-muted" />
          <button type="button" onClick={() => dialog.current?.close()} className="min-h-9 rounded-[8px] border border-line px-2.5 font-mono text-[12px] text-muted hover:text-ink">
            <span className="sr-only">{ui.close}</span><span aria-hidden>Esc</span>
          </button>
        </div>
        <p aria-live="polite" className={cx("px-5 text-[14px] text-muted", hits.length ? "sr-only" : "py-8 text-center")}>
          {hits.length ? ui.results.replace("{count}", String(hits.length)) : ui.noResults}
        </p>
        <ul ref={list} id="docs-hits" role="listbox" aria-label={ui.searchLabel} className="docs-noscroll overflow-y-auto p-2">
          {hits.map((h, i) => (
            <li key={h.href} id={`docs-hit-${i}`} role="option" aria-selected={i === at}>
              <Link href={h.href} tabIndex={-1} onClick={() => dialog.current?.close()} onPointerMove={() => setAt(i)}
                className={cx("flex min-h-12 items-center gap-3 rounded-[10px] px-3 py-2", i === at && "bg-mist")}>
                <span className={cx("grid size-7 place-items-center rounded-[8px] border border-line", i === at ? "text-ink" : "text-muted")}>
                  <Glyph name={h.where === ui.page ? "list" : "link"} className="size-3.5" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[14.5px] font-medium text-ink">{h.title}</span>
                  {h.where !== ui.page && <span className="block truncate text-[12.5px] text-muted">{h.where}</span>}
                </span>
                {i === at && <Glyph name="arrow" className="text-muted" />}
              </Link>
            </li>
          ))}
        </ul>
        <div className="hidden items-center gap-4 border-t border-line px-4 py-2.5 text-[12px] text-muted sm:flex" aria-hidden>
          <span><kbd className="docs-key">↑</kbd> <kbd className="docs-key">↓</kbd> {ui.keysMove}</span>
          <span><kbd className="docs-key">↵</kbd> {ui.keysOpen}</span>
          <span><kbd className="docs-key">Esc</kbd> {ui.keysClose}</span>
        </div>
      </div>
    </dialog>
  );
}

function SearchButton({ label, onOpen, className }: { label: string; onOpen: () => void; className?: string }) {
  return (
    <button type="button" data-testid="docs-search" onClick={onOpen}
      className={cx("flex min-h-9 w-full items-center gap-2 rounded-[10px] border border-line bg-paper pe-1.5 ps-2.5 text-[13.5px] text-muted transition-colors hover:border-[var(--faint)] hover:text-ink", className)}>
      <Glyph name="search" />
      <span className="flex-1 text-start">{label}</span>
      <kbd aria-hidden className="docs-key">⌘K</kbd>
    </button>
  );
}

/** The docs sidebar (a drawer on phones and tablets) and the Cmd/Ctrl+K search. */
export function DocsNav({ model }: { model: NavModel }) {
  const path = norm(usePathname() ?? "/docs");
  const search = useRef<HTMLDialogElement>(null);
  const drawer = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const open = () => { drawer.current?.close(); if (!search.current?.open) search.current?.showModal(); };
    const onKey = (e: globalThis.KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (search.current?.open) search.current.close(); else open();
      }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener(OPEN_SEARCH, open);
    return () => { window.removeEventListener("keydown", onKey); window.removeEventListener(OPEN_SEARCH, open); };
  }, []);
  const openSearch = () => window.dispatchEvent(new Event(OPEN_SEARCH));
  const group = model.groups.find((g) => g.pages.some((p) => p.href === path));
  const page = group?.pages.find((p) => p.href === path);
  return (
    <>
      <div className="sticky top-14 z-30 -mx-[var(--gutter)] flex h-12 items-center gap-1 border-b border-line bg-[var(--header-bg)] px-[calc(var(--gutter)-8px)] backdrop-blur-xl lg:hidden">
        <button type="button" data-testid="docs-menu" aria-haspopup="dialog" aria-label={model.ui.openMenu} onClick={() => drawer.current?.showModal()}
          className="flex min-h-11 min-w-0 flex-1 items-center gap-2.5 rounded-[10px] px-2 text-start text-[14px]">
          <Glyph name="menu" className="size-[18px] text-ink" />
          <span className="min-w-0 truncate">
            {group && <span className="text-muted">{group.title}<span className="mx-1.5 text-faint">/</span></span>}
            <span className="font-medium text-ink">{page?.label ?? model.ui.docs}</span>
          </span>
        </button>
        <button type="button" onClick={openSearch} aria-label={model.ui.searchLabel} className="grid size-11 shrink-0 place-items-center rounded-[10px] text-ink hover:bg-mist">
          <Glyph name="search" className="size-[18px]" />
        </button>
      </div>
      <aside className="hidden border-e border-line lg:block">
        <div className="docs-noscroll sticky top-14 h-[calc(100dvh-56px)] overflow-y-auto overscroll-contain pb-10 pe-3 pt-8">
          <SearchButton label={model.ui.searchDocs} onOpen={openSearch} className="mb-5" />
          <NavList model={model} path={path} />
        </div>
      </aside>
      <dialog ref={drawer} aria-label={model.ui.menu} onClick={closeOnBackdrop}
        className="docs-drawer docs-noscroll m-0 me-auto h-dvh max-h-none w-[min(340px,88vw)] max-w-none overflow-y-auto border-e border-line bg-paper p-0 text-ink backdrop:bg-black/50">
        <div className="sticky top-0 z-10 flex h-14 items-center justify-between border-b border-line bg-paper pe-2 ps-5">
          <span className="text-[15px] font-semibold">{model.ui.docs}</span>
          <button type="button" aria-label={model.ui.closeMenu} onClick={() => drawer.current?.close()} className="grid size-11 place-items-center rounded-[10px] text-muted hover:bg-mist hover:text-ink">
            <Glyph name="close" className="size-5" />
          </button>
        </div>
        <div className="px-3 pb-8 pt-4">
          <SearchButton label={model.ui.searchDocs} onOpen={openSearch} className="mb-4 min-h-11" />
          <NavList model={model} path={path} touch onPick={() => drawer.current?.close()} />
        </div>
      </dialog>
      <Search model={model} dialog={search} />
    </>
  );
}

/** The index page's large search box. */
export function SearchTrigger({ label, className }: { label: string; className?: string }) {
  return (
    <button type="button" onClick={() => window.dispatchEvent(new Event(OPEN_SEARCH))}
      className={cx("flex min-h-12 w-full items-center gap-3 rounded-[14px] border border-line bg-paper pe-2.5 ps-4 text-[15px] text-muted shadow-[0_1px_2px_rgba(0,0,0,0.04)] transition-colors hover:border-[var(--faint)] hover:text-ink", className)}>
      <Glyph name="search" className="size-[18px]" />
      <span className="flex-1 text-start">{label}</span>
      <kbd aria-hidden className="docs-key">⌘K</kbd>
    </button>
  );
}
