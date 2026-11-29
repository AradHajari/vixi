"use client";
// The app's one sidebar (docs/design/SYSTEM.md): logo, New chat, search, the daily destinations, workspaces and chats,
// the account button. A column from 768 px that slides away to nothing; below that a drawer over the page.
// The chat page fills the search and list slots with its own live list (chat/sidebar.tsx ChatsSidebar); every other
// page gets the same list read-only (SidebarChats), so the sidebar looks the same wherever you are.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import Link, { usePathname, useRouter } from "../../platform/router";
import { useBackClose } from "../../lib/back-stack";
import { isApplePlatform, shortcutLabel } from "../../lib/shortcut-label";
import { VixiMark } from "../brand/logo";
import { useT } from "../i18n/provider";
import { applyTheme, currentTheme, type Theme } from "../ui";
import { Glyph } from "../work-app/glyphs";
import { useHasOrg, useOrgState } from "../work-app/org";
import { useMyInvites } from "../work-app/pending-invites";
import { getHost } from "../../platform/host";
import { useAppClient, useAppInstance } from "./app-root";
import { SidebarChats } from "./chat/sidebar";
import { useHelperAsks } from "./chat/team/wire";
import { UiGlyph } from "./chat/tool-icons";
import { Icon } from "./icons";
import { FactoryProvider } from "./code/factory";
import { GlobalPalette } from "./code/global-palette";
import { ProjectsSidebar } from "./code/projects-sidebar";
import { AccountUsage } from "./account-usage";

const LG = "(min-width: 768px)";   // iPad portrait (768-834 pt) keeps the sidebar as a column
function subscribeLg(cb: () => void) { const m = window.matchMedia(LG); m.addEventListener("change", cb); return () => m.removeEventListener("change", cb); }
/** True from 768 px: the sidebar is a column (below: a drawer). */
export function useDesktop(): boolean {
  return useSyncExternalStore(subscribeLg, () => window.matchMedia(LG).matches, () => true);
}

const COLLAPSE_KEY = "tavix:chats:collapsed";

export interface SidebarApi {
  /** Showing right now (column not collapsed, or drawer open). */
  open: boolean;
  desktop: boolean;
  setOpen: (open: boolean) => void;
  toggle: () => void;
  /** Where the chat page puts its search field and its chat list. */
  searchSlot: HTMLElement | null;
  listSlot: HTMLElement | null;
  /** The chat page says "the list is mine" while it is mounted (returns the release); `onNew` is its New chat. */
  claim: (onNew: () => void) => () => void;
}
const Ctx = createContext<SidebarApi | null>(null);
export function useSidebar(): SidebarApi {
  const c = useContext(Ctx);
  if (!c) throw new Error("useSidebar outside the app shell");
  return c;
}

/** Destinations people open every day. Everything else lives in the account menu (ACCOUNT_NAV). */
const NAV: Array<{ href: string; label: string; icon: string }> = [
  { href: "/app/calendar", label: "calendar", icon: "calendar" },
  { href: "/app/automations", label: "automations", icon: "bolt" },
  { href: "/app/files", label: "files", icon: "folder" },
  { href: "/app/connections", label: "connections", icon: "apps" },
];
/** Vixi AI for Work: shown only to people in an organization (GET /orgs/current). */
const WORK_NAV = { href: "/app/work", label: "work", icon: "briefcase" };
const ACCOUNT_NAV: Array<{ href: string; label: string; icon: string }> = [
  { href: "/app/settings", label: "settings", icon: "sliders" },
  { href: "/app/memory", label: "knows", icon: "memory" },
  { href: "/app/devices", label: "devices", icon: "devices" },
  { href: "/app/payments", label: "payments", icon: "card" },
  { href: "/app/activity", label: "activity", icon: "clock" },
];

export function SidebarProvider({ children }: { children: ReactNode }) {
  const desktop = useDesktop();
  const pathname = usePathname() || "/app";
  const [collapsed, setCollapsed] = useState(() => { const w = getHost().windows; return !!w?.secondary && w.initialSidebar !== true; });
  const [drawer, setDrawer] = useState(false);
  const [searchSlot, setSearchSlot] = useState<HTMLElement | null>(null);
  const [listSlot, setListSlot] = useState<HTMLElement | null>(null);
  const [claims, setClaims] = useState(0);
  const onNew = useRef<(() => void) | null>(null);
  // A secondary window (desktop) is chat-focused: its sidebar starts closed and its state is its own (saved with the window by the
  // shell), never the shared preference. The first window and the web keep the saved preference.
  useEffect(() => {
    const w = getHost().windows;
    if (w?.secondary) { setCollapsed(w.initialSidebar !== true); return; }
    try { setCollapsed(localStorage.getItem(COLLAPSE_KEY) === "1"); } catch { /* storage blocked */ }
  }, []);
  const open = desktop ? !collapsed : drawer;
  const setOpen = useCallback((v: boolean) => {
    if (window.matchMedia(LG).matches) {
      setCollapsed(!v);
      const w = getHost().windows;
      if (w?.secondary) { w.setSidebar(v); return; }
      try { localStorage.setItem(COLLAPSE_KEY, v ? "0" : "1"); } catch { /* storage blocked */ }
    }
    else setDrawer(v);
  }, []);
  const toggle = useCallback(() => setOpen(!open), [setOpen, open]);
  const claim = useCallback((fn: () => void) => {
    onNew.current = fn;
    setClaims((n) => n + 1);
    return () => { if (onNew.current === fn) onNew.current = null; setClaims((n) => n - 1); };
  }, []);
  // The drawer closes when the page changes, on Esc and on Android Back.
  useEffect(() => { setDrawer(false); }, [pathname]);
  useBackClose(drawer && !desktop, () => setDrawer(false));
  useEffect(() => {
    if (!drawer || desktop) return;
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setDrawer(false); };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [drawer, desktop]);
  const api = useMemo<SidebarApi>(() => ({ open, desktop, setOpen, toggle, searchSlot, listSlot, claim }), [open, desktop, setOpen, toggle, searchSlot, listSlot, claim]);
  return (
    <Ctx.Provider value={api}>
      <FactoryProvider>
        {/* The chat page (/app) brings its own list and claims the slot once it mounts: reading the read-only list there
            first doubled the app's opening session reads (sf2-perf). */}
        <AppSidebar setSearchSlot={setSearchSlot} setListSlot={setListSlot} ownList={claims === 0 && pathname !== "/app"} onNew={onNew} />
        <GlobalPalette />
        {children}
      </FactoryProvider>
    </Ctx.Provider>
  );
}

function AppSidebar({ setSearchSlot, setListSlot, ownList, onNew }: {
  setSearchSlot: (el: HTMLElement | null) => void; setListSlot: (el: HTMLElement | null) => void; ownList: boolean; onNew: { current: (() => void) | null };
}) {
  const t = useT("app.nav");
  const side = useSidebar();
  const router = useRouter();
  const pathname = usePathname() || "/app";
  const hasOrg = useHasOrg();
  const nav = hasOrg ? [WORK_NAV, ...NAV] : NAV;
  // ⌘ on Apple keyboards, Ctrl elsewhere (chat.tsx takes either); Mac until mounted, as the server renders it.
  const [mac, setMac] = useState(true);
  useEffect(() => { setMac(isApplePlatform()); }, []);
  // The pairing page (/app/connect/browser) belongs to Connections.
  const activeIndex = nav.findIndex((n) => pathname.startsWith(n.href) || (n.href === "/app/connections" && pathname.startsWith("/app/connect/")));
  const modal = !side.desktop && side.open;
  const newChat = () => {
    if (onNew.current) onNew.current(); else router.push("/app");
    if (!side.desktop) side.setOpen(false);
  };
  return (
    <>
      <div aria-hidden className="app-scrim" data-open={modal} onClick={() => side.setOpen(false)} />
      <aside className="app-side" data-open={side.open} inert={!side.open || undefined} aria-label={t("appLabel")} role={modal ? "dialog" : undefined} aria-modal={modal || undefined} data-testid="app-sidebar">
        <div className="app-side-in">
          <div className="app-side-head">
            <Link href="/app" aria-label="Vixi AI" className="app-side-brand"><VixiMark size={22} /><span>Vixi</span></Link>
            <button type="button" className="icon-btn" aria-label={side.desktop ? t("sidebar.hide") : t("sidebar.close")} title={side.desktop ? t("sidebar.hide") : t("sidebar.close")} onClick={() => side.setOpen(false)} data-testid="sidebar-hide">
              <UiGlyph name={side.desktop ? "sidebar" : "x"} />
            </button>
          </div>
          <nav aria-label={t("appLabel")} className="app-side-nav">
            <button type="button" className="side-row" onClick={newChat} data-testid="new-chat">
              <UiGlyph name="compose" className="side-icon" />
              <span className="min-w-0 flex-1 truncate">{t("sidebar.newChat")}</span>
              <kbd className="kbd side-kbd" aria-hidden>{shortcutLabel("o", { shift: true, mac })}</kbd>
            </button>
            <div ref={setSearchSlot} className="app-side-search" />
            <div className="side-nav" style={{ ["--i" as string]: Math.max(0, activeIndex) }}>
              <span aria-hidden className="side-nav-ind" data-on={activeIndex >= 0} />
              {nav.map((n, i) => (
                <Link key={n.href} href={n.href} aria-current={i === activeIndex ? "page" : undefined} className="side-row">
                  {n === WORK_NAV ? <Glyph name="briefcase" className="side-icon" /> : <Icon name={n.icon} className="side-icon" />}
                  <span className="min-w-0 flex-1 truncate">{t(`items.${n.label}`)}</span>
                </Link>
              ))}
            </div>
          </nav>
          <div className="app-side-scroll" data-testid="sessions">
            <ProjectsSidebar />
            <div ref={setListSlot} />
            {ownList && <SidebarChatsLive />}
          </div>
          <div className="app-side-foot"><AccountMenu showTeams={hasOrg === false} /></div>
        </div>
      </aside>
    </>
  );
}

const THEMES: Array<{ value: Theme; icon: string }> = [
  { value: "light", icon: "sun" }, { value: "dark", icon: "moon" }, { value: "system", icon: "monitor" },
];

/** The account row at the bottom of the sidebar: who you are, theme, the pages you rarely need, sign out. */
function AccountMenu({ showTeams }: { showTeams: boolean }) {
  const t = useT("app.nav");
  const tm = useT("app.nav.account");
  const { user, signOut } = useAppClient();
  const { ws } = useAppInstance();
  const pathname = usePathname() || "/app";
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [theme, setTheme] = useState<Theme>("system");
  const root = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  // The "For teams" upsell only once we know the person is in no org at all; an invite waiting turns it into the invite.
  const orgState = useOrgState();
  const noOrg = showTeams && orgState.status === "ready" && !orgState.cur;
  const invited = !!useMyInvites(noOrg)?.length;
  useBackClose(open, () => setOpen(false));
  useEffect(() => { setOpen(false); }, [pathname]);
  useEffect(() => {
    if (!open) return;
    setTheme(currentTheme());
    root.current?.querySelector<HTMLElement>('[role="menu"] [role="menuitem"]')?.focus({ preventScroll: true });
    const down = (e: PointerEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.stopPropagation(); setOpen(false); btn.current?.focus(); return; }
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      const items = Array.from(root.current?.querySelectorAll<HTMLElement>('[role="menu"] [role^="menuitem"]') ?? []);
      const i = items.indexOf(document.activeElement as HTMLElement);
      items[(i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
      e.preventDefault();
    };
    document.addEventListener("pointerdown", down);
    window.addEventListener("keydown", key, true);
    return () => { document.removeEventListener("pointerdown", down); window.removeEventListener("keydown", key, true); };
  }, [open]);
  const initial = (user.name || user.email).slice(0, 1);
  const go = (href: string) => { setOpen(false); router.push(href); };
  return (
    <div ref={root} className="relative">
      <div role="menu" aria-label={tm("menu")} className="menu pop app-account-menu" data-state={open ? "open" : "closed"} inert={!open || undefined} data-testid="account-menu">
        <div className="flex items-center gap-2.5 px-2.5 pb-2 pt-1.5">
          <span aria-hidden className="app-avatar">{initial}</span>
          <div className="min-w-0">
            <p className="truncate text-fs-14 font-medium">{user.name || tm("yourAccount")}</p>
            <p className="truncate text-fs-12 text-muted">{user.email}</p>
          </div>
        </div>
        <div className="seg mx-1 mb-1" role="group" aria-label={tm("theme")} style={{ ["--n" as string]: 3, ["--i" as string]: Math.max(0, THEMES.findIndex((o) => o.value === theme)) }}>
          <span aria-hidden className="seg-thumb" />
          {THEMES.map((o) => (
            <button key={o.value} type="button" role="menuitemradio" aria-checked={theme === o.value} className="seg-opt" onClick={() => { applyTheme(o.value); setTheme(o.value); }}>
              <Icon name={o.icon} /><span className="seg-label">{tm(`themes.${o.value}`)}</span>
            </button>
          ))}
        </div>
        <AccountUsage open={open} onGo={go} />
        <div className="menu-sep" />
        {ACCOUNT_NAV.map((n) => (
          <button key={n.href} type="button" role="menuitem" className="menu-item" aria-current={pathname.startsWith(n.href) ? "page" : undefined} onClick={() => go(n.href)}>
            <Icon name={n.icon} />{t(`items.${n.label}`)}
            {pathname.startsWith(n.href) && <Icon name="check" className="menu-check" strokeWidth={2} />}
          </button>
        ))}
        {noOrg && (
          <button type="button" role="menuitem" className="menu-item" data-testid="work-cta-rail" onClick={() => go(invited ? "/app/work" : "/app/work/onboarding")}>
            <Glyph name="briefcase" className="size-[18px] shrink-0 text-muted" />{invited ? t("invitesWaiting") : t("forTeams")}
            {invited && <span aria-hidden className="dot ms-auto text-accent" />}
          </button>
        )}
        <div className="menu-sep" />
        <button type="button" role="menuitem" className="menu-item" onClick={() => { setOpen(false); void signOut(); }}>
          <Icon name="logout" />{tm("signOut")}
        </button>
      </div>
      <button ref={btn} type="button" className="side-row app-account" aria-haspopup="menu" aria-expanded={open}
        aria-label={tm("label", { email: user.email })} onClick={() => setOpen((o) => !o)} data-testid="account-button">
        <span className="app-avatar" aria-hidden>
          {initial}
          <span className="app-avatar-dot" data-live={ws === "open"} />
        </span>
        <span className="min-w-0 flex-1 truncate text-start">{user.name || user.email}</span>
        {invited && <span aria-hidden className="dot text-accent" />}
        <svg viewBox="0 0 16 16" className="size-4 shrink-0 text-faint-text" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M5 6.5 8 3.5l3 3M5 9.5l3 3 3-3" /></svg>
        <span className="sr-only">{ws === "open" ? tm("connected") : tm("reconnecting")}</span>
      </button>
    </div>
  );
}

/** The button that brings the sidebar back (chat header, page top bar). Renders nothing while the sidebar shows. */
export function SidebarToggle({ className }: { className?: string }) {
  const t = useT("app.nav");
  const side = useSidebar();
  if (side.open && side.desktop) return null;
  return (
    <button type="button" className={className ? `icon-btn icon-btn-lg ${className}` : "icon-btn icon-btn-lg"} aria-label={t("sidebar.show")} title={t("sidebar.show")} aria-expanded={side.open} onClick={() => side.setOpen(true)} data-testid="sidebar-show">
      <UiGlyph name="sidebar" />
    </button>
  );
}

/** The chat list of the other pages, with the same "a helper needs you" marks as the chat page's own list. */
function SidebarChatsLive() {
  const { client } = useAppClient();
  return <SidebarChats needsYou={useHelperAsks(client)} />;
}
