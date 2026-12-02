"use client";
// The app's navigation (docs/design/SYSTEM.md): a narrow rail with every section, settings and the account, always shown
// from 768 px; next to it the panel with the list of the open section (chats, or Code's projects), which slides away to
// nothing. Below 768 px both are one drawer over the page.
// The chat page fills the panel's search and list slots with its own live list (chat/sidebar.tsx ChatsSidebar); every
// other page gets the same list read-only (SidebarChats).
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

/** The rail (AppRail): every section, always visible. Chats and Code also own the panel next to it. */
type RailItem = { id: string; href: string; label: string; icon: string };
const RAIL_MAIN: RailItem[] = [
  { id: "chats", href: "/app", label: "rail.chats", icon: "chat" },
  { id: "code", href: "/app/code", label: "rail.code", icon: "code" },
  { id: "tasks", href: "/app/tasks", label: "items.tasks", icon: "check-circle" },
  { id: "calendar", href: "/app/calendar", label: "items.calendar", icon: "calendar" },
  { id: "agents", href: "/app/agents", label: "items.agents", icon: "agent" },
  { id: "automations", href: "/app/automations", label: "items.automations", icon: "bolt" },
  { id: "files", href: "/app/files", label: "items.files", icon: "folder" },
  { id: "connections", href: "/app/connections", label: "items.connections", icon: "apps" },
];
/** Vixi AI for Work: shown only to people in an organization (GET /orgs/current). */
const WORK_ITEM: RailItem = { id: "work", href: "/app/work", label: "items.work", icon: "briefcase" };
const RAIL_MORE: RailItem[] = [
  { id: "memory", href: "/app/memory", label: "items.knows", icon: "memory" },
  { id: "devices", href: "/app/devices", label: "items.devices", icon: "devices" },
  { id: "activity", href: "/app/activity", label: "items.activity", icon: "clock" },
  { id: "payments", href: "/app/payments", label: "items.payments", icon: "card" },
];
const SETTINGS_ITEM: RailItem = { id: "settings", href: "/app/settings", label: "items.settings", icon: "sliders" };
const ALL_ITEMS = [...RAIL_MAIN, WORK_ITEM, ...RAIL_MORE, SETTINGS_ITEM];

/** The section a page belongs to. The chat page has none of its own: it shows under whichever list panel is open. */
function sectionOf(pathname: string): string | null {
  if (pathname === "/app") return null;
  if (pathname.startsWith("/app/w/")) return "chats";
  if (pathname.startsWith("/app/connect/")) return "connections";   // the pairing page belongs to Connections
  if (pathname.startsWith("/app/billing")) return "settings";
  return ALL_ITEMS.find((n) => n.href !== "/app" && pathname.startsWith(n.href))?.id ?? null;
}
type Panel = "chats" | "code";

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
  // ⌘ on Apple keyboards, Ctrl elsewhere (chat.tsx takes either); Mac until mounted, as the server renders it.
  const [mac, setMac] = useState(true);
  useEffect(() => { setMac(isApplePlatform()); }, []);
  const section = sectionOf(pathname);
  // The chat page keeps the list it was opened from, so a project chat opened from Code stays under Code.
  const [panel, setPanel] = useState<Panel>(section === "code" ? "code" : "chats");
  useEffect(() => { if (section) setPanel(section === "code" ? "code" : "chats"); }, [section]);
  const active = section ?? panel;
  const modal = !side.desktop && side.open;
  const newChat = () => {
    if (onNew.current) onNew.current(); else router.push("/app");
    if (!side.desktop) side.setOpen(false);
  };
  const pick = (n: RailItem) => {
    if (n.id !== "chats" && n.id !== "code") return;
    if (active === n.id && side.desktop && !side.open) side.setOpen(true);
    setPanel(n.id);
  };
  // ⌘O / Ctrl+O adds a project from anywhere; outside Code the Code panel (which owns the dialog) opens with it.
  useEffect(() => {
    if (panel === "code") return;
    const h = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== "o") return;
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === "TEXTAREA" || el.isContentEditable)) return;
      e.preventDefault();
      router.push("/app/code?add=1");
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [panel, router]);
  const title = panel === "code" ? t("rail.code") : t("rail.chats");
  return (
    <>
      <div aria-hidden className="app-scrim" data-open={modal} onClick={() => side.setOpen(false)} />
      <div className="app-nav" data-open={side.open} inert={(!side.desktop && !side.open) || undefined} role={modal ? "dialog" : undefined} aria-modal={modal || undefined} aria-label={modal ? t("appLabel") : undefined}>
        <AppRail active={active} hasOrg={hasOrg} onPick={pick} />
        <aside className="app-side" data-open={side.open || !side.desktop} inert={(side.desktop && !side.open) || undefined} aria-label={title} data-testid="app-sidebar" data-panel={panel}>
          <div className="app-side-in">
            <div className="app-side-head">
              <h2 className="app-side-title">{title}</h2>
              <button type="button" className="icon-btn" aria-label={side.desktop ? t("sidebar.hide") : t("sidebar.close")} title={side.desktop ? t("sidebar.hide") : t("sidebar.close")} onClick={() => side.setOpen(false)} data-testid="sidebar-hide">
                <UiGlyph name={side.desktop ? "sidebar" : "x"} />
              </button>
            </div>
            {panel === "chats" ? (
              <>
                <div className="app-side-nav">
                  <button type="button" className="side-row" onClick={newChat} data-testid="new-chat">
                    <UiGlyph name="compose" className="side-icon" />
                    <span className="min-w-0 flex-1 truncate">{t("sidebar.newChat")}</span>
                    <kbd className="kbd side-kbd" aria-hidden>{shortcutLabel("o", { shift: true, mac })}</kbd>
                  </button>
                  <div ref={setSearchSlot} className="app-side-search" />
                </div>
                <div className="app-side-scroll" data-testid="sessions">
                  <div ref={setListSlot} />
                  {ownList && <SidebarChatsLive />}
                </div>
              </>
            ) : (
              <div className="app-side-scroll"><ProjectsSidebar /></div>
            )}
          </div>
        </aside>
      </div>
    </>
  );
}

/** The always-visible column of sections (icons, names in tooltips); settings and the account at the bottom. */
function AppRail({ active, hasOrg, onPick }: { active: string; hasOrg: boolean | null; onPick: (n: RailItem) => void }) {
  const t = useT("app.nav");
  const main = hasOrg ? [RAIL_MAIN[0], RAIL_MAIN[1], WORK_ITEM, ...RAIL_MAIN.slice(2)] : RAIL_MAIN;
  const item = (n: RailItem) => (
    <Link key={n.id} href={n.href} className="rail-item" aria-current={active === n.id ? "page" : undefined} aria-label={t(n.label)} title={t(n.label)} onClick={() => onPick(n)} data-testid={`rail-${n.id}`}>
      {n === WORK_ITEM ? <Glyph name="briefcase" className="rail-icon" /> : <Icon name={n.icon} className="rail-icon" />}
    </Link>
  );
  return (
    <nav className="app-rail" aria-label={t("appLabel")}>
      <div className="app-rail-head">
        <Link href="/app" aria-label="Vixi AI" title="Vixi AI" className="app-rail-brand" onClick={() => onPick(RAIL_MAIN[0])}><VixiMark size={22} /></Link>
      </div>
      <div className="app-rail-list">
        {main.map(item)}
        <span aria-hidden className="rail-sep" />
        {RAIL_MORE.map(item)}
      </div>
      <div className="app-rail-foot">
        {item(SETTINGS_ITEM)}
        <AccountMenu showTeams={hasOrg === false} />
      </div>
    </nav>
  );
}

const THEMES: Array<{ value: Theme; icon: string }> = [
  { value: "light", icon: "sun" }, { value: "dark", icon: "moon" }, { value: "system", icon: "monitor" },
];

/** The account button at the bottom of the rail: who you are, theme, usage, sign out. */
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
      <button ref={btn} type="button" className="rail-item rail-account" aria-haspopup="menu" aria-expanded={open}
        aria-label={tm("label", { email: user.email })} title={user.name || user.email} onClick={() => setOpen((o) => !o)} data-testid="account-button">
        <span className="app-avatar" aria-hidden>
          {initial}
          <span className="app-avatar-dot" data-live={ws === "open"} />
        </span>
        {invited && <span aria-hidden className="dot rail-dot text-accent" />}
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
