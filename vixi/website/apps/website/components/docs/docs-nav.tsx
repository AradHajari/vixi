"use client";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import Link from "@vixi/ui/components/i18n/link";
import { usePathname } from "@vixi/ui/components/i18n/provider";
import { cx } from "@vixi/ui/lib/cx";
import { Icon } from "./icons";
import { DOCS, DOC_GROUPS, DOC_ORDER, navLabel, type DocKey } from "./nav";

/** Any element can open the search with this event (the overview hero does). */
export const OPEN_SEARCH = "docs:search";

/** Closes a dialog when its backdrop (the dialog element itself) is clicked. */
const closeOnBackdrop = (ref: RefObject<HTMLDialogElement | null>) => (e: { target: EventTarget }) => { if (e.target === ref.current) ref.current?.close(); };

/** The path without its locale prefix, so /fr/docs/chat matches /docs/chat. */
const docPath = (path: string) => path.replace(/^\/[a-z]{2}(?:-[A-Za-z]+)?(?=\/docs(?:\/|$))/, "").replace(/\/$/, "") || "/";
const activeKey = (path: string) => DOC_ORDER.find((k) => DOCS[k]!.href === docPath(path));

function NavList({ path, onPick, touch = false }: { path: string; onPick?: () => void; touch?: boolean }) {
  const current = activeKey(path);
  const currentGroup = DOC_GROUPS.findIndex((g) => current && g.pages.includes(current));
  const [open, setOpen] = useState<Set<number>>(() => new Set([Math.max(currentGroup, 0)]));
  // A page opened from search or a link always shows its group.
  useEffect(() => { if (currentGroup >= 0) setOpen((s) => (s.has(currentGroup) ? s : new Set(s).add(currentGroup))); }, [currentGroup]);
  const toggle = (i: number) => setOpen((s) => { const n = new Set(s); if (n.has(i)) n.delete(i); else n.add(i); return n; });
  return (
    <nav aria-label="Docs" lang="en" dir="ltr">
      <ul className="space-y-0.5">
        {DOC_GROUPS.map((g, i) => {
          const isOpen = open.has(i);
          const id = `docs-group-${i}${touch ? "-m" : ""}`;
          return (
            <li key={g.title}>
              <button type="button" aria-expanded={isOpen} aria-controls={id} onClick={() => toggle(i)}
                className={cx("group flex w-full items-center gap-2.5 rounded-[10px] px-2.5 text-start text-[13.5px] font-medium transition-colors hover:bg-mist",
                  touch ? "min-h-11" : "min-h-8", i === currentGroup ? "text-ink" : "text-ink/80 hover:text-ink")}>
                <span className={cx("grid size-6 place-items-center rounded-[7px] border border-line", i === currentGroup ? "bg-ink text-ink-fg border-transparent" : "bg-paper text-muted")}>
                  <Icon name={g.icon} className="size-3.5" />
                </span>
                <span className="min-w-0 flex-1 truncate">{g.title}</span>
                <span className={cx("text-faint transition-transform duration-200 motion-reduce:transition-none", isOpen && "rotate-90")}><Icon name="chevron" className="size-3.5" /></span>
              </button>
              <ul id={id} hidden={!isOpen} className="mb-2 ms-[21px] mt-0.5 border-s border-line ps-2">
                {g.pages.map((k: DocKey) => {
                  const on = k === current;
                  return (
                    <li key={k}>
                      <Link href={DOCS[k]!.href} onClick={onPick} aria-current={on ? "page" : undefined} data-active={on || undefined}
                        className={cx("relative flex items-center truncate rounded-[8px] px-2.5 text-[13.5px] transition-colors",
                          touch ? "min-h-11" : "min-h-[30px]",
                          on ? "bg-mist font-medium text-ink before:absolute before:-start-[9px] before:inset-y-1.5 before:w-0.5 before:rounded-full before:bg-iris" : "text-muted hover:bg-mist/70 hover:text-ink")}>
                        <span className="truncate">{navLabel(k)}</span>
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

const INDEX = DOC_ORDER.flatMap((k) => {
  const p = DOCS[k]!;
  return [
    { href: p.href, title: p.title, where: "Page", text: `${p.title} ${p.description}`.toLowerCase() },
    ...p.sections.map((x) => ({ href: `${p.href}#${x.id}`, title: x.title, where: p.title, text: `${p.title} ${x.title} ${x.find ?? ""}`.toLowerCase() })),
  ];
});

function Search({ dialog }: { dialog: RefObject<HTMLDialogElement | null> }) {
  const [q, setQ] = useState("");
  const [at, setAt] = useState(0);
  const list = useRef<HTMLUListElement>(null);
  const hits = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return INDEX.filter((e) => e.where === "Page").slice(0, 20);
    // Matches in the title first, then in page order.
    const inTitle = (e: (typeof INDEX)[number]) => (words.every((w) => e.title.toLowerCase().includes(w)) ? 0 : 1);
    return INDEX.filter((e) => words.every((w) => e.text.includes(w))).sort((a, b) => inTitle(a) - inTitle(b)).slice(0, 20);
  }, [q]);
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
    <dialog ref={dialog} aria-label="Search docs" lang="en" onClick={closeOnBackdrop(dialog)} onClose={() => { setQ(""); setAt(0); }}
      className="docs-search mx-auto mt-[10vh] w-[min(620px,calc(100vw-24px))] overflow-hidden rounded-[18px] border border-line bg-paper p-0 text-ink shadow-2xl backdrop:bg-black/50 backdrop:backdrop-blur-[2px]">
      <div className="flex max-h-[70vh] flex-col">
        <div className="flex items-center gap-3 border-b border-line ps-4 pe-2">
          <Icon name="search" className="size-[18px] text-muted" />
          <input autoFocus type="text" value={q} placeholder="Search docs" aria-label="Search docs" role="combobox" aria-expanded aria-controls="docs-hits"
            aria-activedescendant={hits[at] ? `docs-hit-${at}` : undefined} autoComplete="off"
            onChange={(e) => { setQ(e.target.value); setAt(0); }} onKeyDown={onKey}
            className="min-h-14 min-w-0 flex-1 bg-transparent text-[16px] text-ink outline-none placeholder:text-faint-text" />
          <button type="button" onClick={() => dialog.current?.close()} className="min-h-9 rounded-[8px] border border-line px-2.5 font-mono text-[12px] text-muted hover:text-ink">
            <span className="sr-only">Close</span><span aria-hidden>Esc</span>
          </button>
        </div>
        <p aria-live="polite" className={cx("px-5 text-[14px] text-muted", hits.length ? "sr-only" : "py-8 text-center")}>{hits.length ? `${hits.length} results` : "No results. Try another word."}</p>
        <ul ref={list} id="docs-hits" role="listbox" aria-label="Results" className="docs-noscroll overflow-y-auto p-2">
          {hits.map((h, i) => (
            <li key={h.href} id={`docs-hit-${i}`} role="option" aria-selected={i === at}>
              <Link href={h.href} tabIndex={-1} onClick={() => dialog.current?.close()} onPointerMove={() => setAt(i)}
                className={cx("flex min-h-12 items-center gap-3 rounded-[10px] px-3 py-2", i === at && "bg-mist")}>
                <span className={cx("grid size-7 place-items-center rounded-[8px] border border-line", i === at ? "text-ink" : "text-muted")}>
                  <Icon name={h.where === "Page" ? "list" : "link"} className="size-3.5" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[14.5px] font-medium text-ink">{h.title}</span>
                  {h.where !== "Page" && <span className="block truncate text-[12.5px] text-muted">{h.where}</span>}
                </span>
                {i === at && <Icon name="arrow" className="size-4 text-muted" />}
              </Link>
            </li>
          ))}
        </ul>
        <div className="hidden items-center gap-4 border-t border-line px-4 py-2.5 text-[12px] text-muted sm:flex" aria-hidden>
          <span><kbd className="docs-key">↑</kbd> <kbd className="docs-key">↓</kbd> to move</span>
          <span><kbd className="docs-key">↵</kbd> to open</span>
          <span><kbd className="docs-key">Esc</kbd> to close</span>
        </div>
      </div>
    </dialog>
  );
}

function SearchButton({ onOpen, className }: { onOpen: () => void; className?: string }) {
  return (
    <button type="button" data-testid="docs-search" onClick={onOpen} lang="en" dir="ltr"
      className={cx("flex min-h-9 w-full items-center gap-2 rounded-[10px] border border-line bg-paper ps-2.5 pe-1.5 text-[13.5px] text-muted transition-colors hover:border-[var(--faint)] hover:text-ink", className)}>
      <Icon name="search" className="size-4" />
      <span className="flex-1 text-start">Search docs</span>
      <kbd aria-hidden dir="ltr" className="docs-key">⌘K</kbd>
    </button>
  );
}

/** The docs sidebar (a drawer on phones and tablets) and the Cmd/Ctrl+K search. */
export function DocsNav() {
  const path = usePathname() ?? "";
  const search = useRef<HTMLDialogElement>(null);
  const drawer = useRef<HTMLDialogElement>(null);
  const side = useRef<HTMLDivElement>(null);
  const openSearch = () => { drawer.current?.close(); if (!search.current?.open) search.current?.showModal(); };
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (search.current?.open) search.current.close();
        else openSearch();
      }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener(OPEN_SEARCH, openSearch);
    return () => { window.removeEventListener("keydown", onKey); window.removeEventListener(OPEN_SEARCH, openSearch); };
  }, []);
  // Keep the current page visible in the sidebar without moving the page itself.
  useEffect(() => {
    const box = side.current;
    const el = box?.querySelector<HTMLElement>("[data-active]");
    if (!box || !el) return;
    const a = el.getBoundingClientRect(), b = box.getBoundingClientRect();
    if (a.top < b.top + 60 || a.bottom > b.bottom - 24) box.scrollTop += a.top - b.top - b.height / 3;
  }, [path]);
  const current = activeKey(path);
  const group = DOC_GROUPS.find((g) => current && g.pages.includes(current));
  return (
    <>
      <div dir="ltr" className="sticky top-14 z-30 -mx-[var(--gutter)] flex h-12 items-center gap-1 border-b border-line bg-[var(--header-bg,var(--paper))] px-[calc(var(--gutter)-8px)] backdrop-blur-xl lg:hidden" lang="en">
        <button type="button" data-testid="docs-menu" aria-haspopup="dialog" aria-label="Open docs menu" onClick={() => drawer.current?.showModal()}
          className="flex min-h-11 min-w-0 flex-1 items-center gap-2.5 rounded-[10px] px-2 text-start text-[14px]">
          <Icon name="menu" className="size-[18px] text-ink" />
          <span className="min-w-0 truncate">
            {group && <span className="text-muted">{group.title}<span className="mx-1.5 text-faint">/</span></span>}
            <span className="font-medium text-ink">{current ? navLabel(current) : "Docs"}</span>
          </span>
        </button>
        <button type="button" onClick={openSearch} aria-label="Search docs" className="grid size-11 shrink-0 place-items-center rounded-[10px] text-ink hover:bg-mist">
          <Icon name="search" className="size-[18px]" />
        </button>
      </div>
      <aside className="hidden border-e border-line lg:block">
        <div ref={side} className="docs-noscroll sticky top-14 h-[calc(100dvh-56px)] overflow-y-auto overscroll-contain pb-10 pe-3 pt-8">
          <SearchButton onOpen={openSearch} className="mb-5" />
          <NavList path={path} />
        </div>
      </aside>
      <dialog ref={drawer} aria-label="Docs menu" lang="en" onClick={closeOnBackdrop(drawer)}
        className="docs-drawer docs-noscroll m-0 me-auto h-dvh max-h-none w-[min(340px,88vw)] max-w-none overflow-y-auto border-e border-line bg-paper p-0 text-ink backdrop:bg-black/50">
        <div className="sticky top-0 z-10 flex h-14 items-center justify-between border-b border-line bg-paper ps-5 pe-2">
          <span className="text-[15px] font-semibold">Docs</span>
          <button type="button" aria-label="Close docs menu" onClick={() => drawer.current?.close()} className="grid size-11 place-items-center rounded-[10px] text-muted hover:bg-mist hover:text-ink">
            <Icon name="close" className="size-5" />
          </button>
        </div>
        <div className="px-3 pb-8 pt-4">
          <SearchButton onOpen={openSearch} className="mb-4 min-h-11" />
          <NavList path={path} touch onPick={() => drawer.current?.close()} />
        </div>
      </dialog>
      <Search dialog={search} />
    </>
  );
}

/** A button that opens the docs search (for server components). */
export function SearchTrigger({ className }: { className?: string }) {
  return (
    <button type="button" onClick={() => window.dispatchEvent(new Event(OPEN_SEARCH))} lang="en"
      className={cx("flex min-h-12 w-full items-center gap-3 rounded-[14px] border border-line bg-paper ps-4 pe-2.5 text-[15px] text-muted shadow-[0_1px_2px_rgba(0,0,0,0.04)] transition-colors hover:border-[var(--faint)] hover:text-ink", className)}>
      <Icon name="search" className="size-[18px]" />
      <span className="flex-1 text-start">Search the docs</span>
      <kbd aria-hidden dir="ltr" className="docs-key">⌘K</kbd>
    </button>
  );
}

/** "On this page": a sticky list with the section being read highlighted (wide screens), or a compact disclosure (narrow). */
export function Toc({ items, inline = false }: { items: ReadonlyArray<readonly [string, string]>; inline?: boolean }) {
  const [active, setActive] = useState(items[0]?.[0] ?? "");
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (inline) return;
    let raf = 0;
    const update = () => {
      raf = 0;
      let current = items[0]?.[0] ?? "";
      for (const [id] of items) {
        const el = document.getElementById(id);
        if (el && el.getBoundingClientRect().top <= 130) current = id;
      }
      if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4) current = items[items.length - 1]?.[0] ?? current;
      setActive(current);
    };
    const onScroll = () => { if (!raf) raf = requestAnimationFrame(update); };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => { window.removeEventListener("scroll", onScroll); window.removeEventListener("resize", onScroll); if (raf) cancelAnimationFrame(raf); };
  }, [items, inline]);
  useEffect(() => {
    const el = box.current?.querySelector<HTMLElement>("[aria-current]");
    const b = box.current;
    if (el && b && (el.offsetTop < b.scrollTop || el.offsetTop + el.offsetHeight > b.scrollTop + b.clientHeight)) b.scrollTop = el.offsetTop - b.clientHeight / 3;
  }, [active]);
  if (inline) {
    return (
      <nav aria-label="On this page" lang="en" dir="ltr" className="docs-toc-inline my-6 border-y border-line">
        <button type="button" aria-expanded={open} aria-controls="docs-toc-list" onClick={() => setOpen((o) => !o)}
          className="flex min-h-11 w-full items-center gap-2 text-[14px] font-medium text-ink">
          <Icon name="list" className="size-4 text-muted" />
          <span className="flex-1 text-start">On this page</span>
          <span className="text-[13px] font-normal text-muted">{items.length}</span>
          <span className={cx("text-muted transition-transform duration-200 motion-reduce:transition-none", open && "rotate-90")}><Icon name="chevron" className="size-4" /></span>
        </button>
        <ul id="docs-toc-list" hidden={!open} className="pb-2">
          {items.map(([id, title]) => (
            <li key={id}><a href={`#${id}`} onClick={() => setOpen(false)} className="flex min-h-10 items-center border-s border-line ps-4 text-[14px] text-muted hover:border-ink hover:text-ink">{title}</a></li>
          ))}
        </ul>
      </nav>
    );
  }
  return (
    <nav aria-label="On this page" lang="en" dir="ltr" className="sticky top-14 pt-10">
      <p className="mb-3 flex items-center gap-2 text-[12.5px] font-medium text-ink"><Icon name="list" className="size-3.5 text-muted" />On this page</p>
      <ul ref={box} className="docs-noscroll relative max-h-[calc(100dvh-180px)] overflow-y-auto border-s border-line">
        {items.map(([id, title]) => {
          const on = active === id;
          return (
            <li key={id}>
              <a href={`#${id}`} aria-current={on ? "location" : undefined}
                className={cx("-ms-px block border-s py-[5px] ps-3.5 text-[13px] leading-snug transition-colors", on ? "border-iris font-medium text-ink" : "border-transparent text-muted hover:text-ink")}>
                {title}
              </a>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
