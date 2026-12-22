import { Link } from "../../ui/link";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { AppGlyph, appName, Chevron } from "../marketing";
import { LineIcon } from "../marketing/line-icon";
import { cx } from "../../ui/cx";
import { Mascot } from "../../ui/brand/mascot";
import { usePagePath, useT } from "../../ui/i18n/provider";
import { buildNav, isActive, isPanel, type NavGroup, type NavPanel } from "./nav-data";

/** The navigation in the current language (memoized per locale). */
export function useNav() {
  const t = useT();
  return useMemo(() => buildNav(t), [t]);
}

const OPEN_DELAY = 120;
const CLOSE_DELAY = 200;
const FOCUSABLE = 'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])';

export type MegaMenu = ReturnType<typeof useMegaMenu>;

/**
 * The desktop menu's state. The header places its three parts: `MegaNav` (inside the bar), `MegaSheet`
 * (a sibling of the bar, so its backdrop blur sees the page) and `MegaScrim` (the dim layer).
 */
export function useMegaMenu() {
  const nav = useNav();
  const path = usePagePath();
  const [open, setOpenState] = useState<string | null>(null);
  const openRef = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const sheetRef = useRef<HTMLDivElement>(null);
  const navRef = useRef<HTMLElement>(null);

  const set = useCallback((id: string | null) => {
    if (openRef.current === id) return;
    openRef.current = id;
    setOpenState(id);
  }, []);
  const clear = useCallback(() => {
    clearTimeout(timer.current);
    timer.current = undefined;
  }, []);

  /** Pointer entered a top item. Opens after the intent delay; switches at once when a panel is already open. */
  const hoverOpen = useCallback(
    (id: string) => {
      clear();
      if (openRef.current) {
        set(id);
        return;
      }
      timer.current = setTimeout(() => set(id), OPEN_DELAY);
    },
    [clear, set],
  );
  const hoverClose = useCallback(() => {
    clear();
    if (!openRef.current) return;
    timer.current = setTimeout(() => set(null), CLOSE_DELAY);
  }, [clear, set]);
  const close = useCallback(
    (focusTrigger = false) => {
      clear();
      const was = openRef.current;
      set(null);
      if (focusTrigger && was) document.getElementById(`mm-t-${was}`)?.focus();
    },
    [clear, set],
  );

  const focusFirst = useCallback((id: string) => {
    // Wait for the panel to lose `inert` before moving focus into it.
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        document.getElementById(`mm-p-${id}`)?.querySelector<HTMLElement>(FOCUSABLE)?.focus();
      }),
    );
  }, []);

  /** Tap or Enter on a top item. A mouse click follows its link instead: hovering already shows the panel. */
  const press = useCallback(
    (id: string, keyboard: boolean) => {
      clear();
      if (openRef.current === id) {
        set(null);
        return;
      }
      set(id);
      if (keyboard) focusFirst(id);
    },
    [clear, set, focusFirst],
  );

  useEffect(() => {
    if (!open) return;
    const y0 = window.scrollY;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        close(true);
      }
    };
    const onScroll = () => {
      if (Math.abs(window.scrollY - y0) > 8) close();
    };
    const onFocus = (e: FocusEvent) => {
      const t = e.target as Node | null;
      if (t && !sheetRef.current?.contains(t) && !navRef.current?.contains(t)) close();
    };
    const mq = matchMedia("(min-width: 1024px)");
    const onMq = () => {
      if (!mq.matches) close();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onScroll, { passive: true });
    document.addEventListener("focusin", onFocus);
    mq.addEventListener("change", onMq);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onScroll);
      document.removeEventListener("focusin", onFocus);
      mq.removeEventListener("change", onMq);
    };
  }, [open, close]);

  useEffect(() => clear, [clear]);

  return {
    nav,
    open,
    path,
    hoverOpen,
    hoverClose,
    keep: clear,
    close,
    press,
    focusFirst,
    sheetRef,
    navRef,
  };
}

/** Tab order: item → its panel's links → the next item. Shift+Tab walks back the same way. */
function tabBetween(m: MegaMenu, e: ReactKeyboardEvent, id: string) {
  if (e.key !== "Tab") return;
  const panel = document.getElementById(`mm-p-${id}`);
  const items = [...(panel?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];
  if (!items.length) return;
  const trigger = document.getElementById(`mm-t-${id}`);
  const active = document.activeElement as HTMLElement | null;
  if (active === trigger && !e.shiftKey) {
    e.preventDefault();
    items[0].focus();
    return;
  }
  if (active === items[0] && e.shiftKey) {
    e.preventDefault();
    trigger?.focus();
    return;
  }
  if (active === items[items.length - 1] && !e.shiftKey) {
    // Move to the next top item (or whatever follows the nav) and close.
    const tops = [
      ...(m.navRef.current?.querySelectorAll<HTMLElement>("[data-mm-top]") ?? []),
    ].filter((el) => el.offsetParent !== null);
    const next = tops[tops.indexOf(trigger as HTMLElement) + 1];
    e.preventDefault();
    m.close();
    if (next) next.focus();
    else {
      const after = [
        ...(document.querySelector("[data-mm-after]")?.querySelectorAll<HTMLElement>(FOCUSABLE) ??
          []),
      ].find((el) => el.offsetParent !== null);
      after?.focus();
    }
  }
}

/**
 * The top items. Each one links to its page, so a mouse click always goes somewhere, even before this script
 * runs. Touch and the keyboard cannot hover, so there it is a button that opens the panel.
 */
export function MegaNav({ m, className }: { m: MegaMenu; className?: string }) {
  const t = useT("header");
  const pointer = useRef("");
  return (
    <nav
      ref={m.navRef}
      aria-label={t("mainNav")}
      className={className}
      onPointerLeave={(e) => {
        if (e.pointerType === "mouse") m.hoverClose();
      }}
    >
      <ul className="flex items-center">
        {m.nav.map((n) => {
          if (!isPanel(n)) {
            const current = isActive(m.path, n.href);
            return (
              <li key={n.id}>
                <Link
                  href={n.href}
                  data-mm-top
                  aria-current={current ? "page" : undefined}
                  onPointerEnter={(e) => {
                    if (e.pointerType === "mouse") m.hoverClose();
                  }}
                  className={cx("mm-top", current && "is-current")}
                >
                  {n.label}
                </Link>
              </li>
            );
          }
          const expanded = m.open === n.id;
          const current =
            n.groups.some((g) => g.links.some((l) => isActive(m.path, l.href))) ||
            isActive(m.path, n.overview.href);
          return (
            <li key={n.id}>
              <Link
                href={n.href ?? n.overview.href}
                role="button"
                id={`mm-t-${n.id}`}
                data-mm-top
                aria-expanded={expanded}
                aria-controls={`mm-p-${n.id}`}
                onPointerEnter={(e) => {
                  if (e.pointerType === "mouse") m.hoverOpen(n.id);
                }}
                onPointerDown={(e) => {
                  pointer.current = e.pointerType;
                }}
                onClick={(e) => {
                  const keyboard = e.detail === 0;
                  if (!keyboard && pointer.current === "mouse") {
                    m.close();
                    return;
                  }
                  e.preventDefault();
                  m.press(n.id, keyboard);
                }}
                onKeyDown={(e) => {
                  if (e.key === " ") {
                    e.preventDefault();
                    m.press(n.id, true);
                  } else if (e.key === "ArrowDown") {
                    e.preventDefault();
                    if (m.open !== n.id) m.press(n.id, true);
                    else m.focusFirst(n.id);
                  } else if (expanded) tabBetween(m, e, n.id);
                }}
                className={cx("mm-top", (expanded || current) && "is-current")}
              >
                {n.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

/** The flyout sheet: one surface whose height follows the active panel; panels cross-fade inside it. */
export function MegaSheet({ m, tone }: { m: MegaMenu; tone?: "dark" }) {
  const [heights, setHeights] = useState<Record<string, number>>({});
  const inner = useRef<Record<string, HTMLDivElement | null>>({});

  useLayoutEffect(() => {
    const ro = new ResizeObserver(() => {
      const next: Record<string, number> = {};
      for (const [id, el] of Object.entries(inner.current)) if (el) next[id] = el.offsetHeight;
      setHeights(next);
    });
    for (const el of Object.values(inner.current)) if (el) ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const h = m.open ? (heights[m.open] ?? 0) : 0;
  return (
    <div
      ref={m.sheetRef}
      data-theme={tone}
      data-open={m.open ? "" : undefined}
      className="mm-sheet hidden lg:block"
      style={{ height: h } as CSSProperties}
      onPointerEnter={(e) => {
        if (e.pointerType === "mouse") m.keep();
      }}
      onPointerLeave={(e) => {
        if (e.pointerType === "mouse") m.hoverClose();
      }}
    >
      {m.nav.filter(isPanel).map((p) => {
        const active = m.open === p.id;
        return (
          <div
            key={p.id}
            id={`mm-p-${p.id}`}
            role="region"
            aria-labelledby={`mm-t-${p.id}`}
            data-active={active ? "" : undefined}
            inert={!active}
            className="mm-panel"
            onKeyDown={(e) => tabBetween(m, e, p.id)}
          >
            <div
              ref={(el) => {
                inner.current[p.id] = el;
              }}
              className="container-wide pb-11 pt-8"
            >
              <PanelBody p={p} />
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** Dims and softly blurs the page behind an open sheet; a click on it closes the menu. */
export function MegaScrim({ m }: { m: MegaMenu }) {
  return (
    <div
      aria-hidden
      data-open={m.open ? "" : undefined}
      className="mm-scrim hidden lg:block"
      onClick={() => m.close()}
      onPointerEnter={(e) => {
        if (e.pointerType === "mouse") m.hoverClose();
      }}
    />
  );
}

/** Stagger index for the items' entrance (CSS: 60 ms + i × 22 ms). Columns start one step apart. */
const st = (i: number): CSSProperties => ({ "--i": i }) as CSSProperties;

function PanelBody({ p }: { p: NavPanel }) {
  if (p.apps) return <AppsPanel p={p} apps={p.apps} />;
  if (p.id === "download") return <DownloadPanel p={p} />;
  return (
    <div
      className={cx(
        "grid gap-12 xl:gap-16",
        p.groups.length === 1
          ? "grid-cols-[minmax(0,1fr)_minmax(0,300px)]"
          : "grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)_minmax(0,300px)]",
      )}
    >
      {p.groups.map((g, c) => (
        <div key={g.title} className="flex flex-col">
          <LinkColumn g={g} col={c} />
          {c === p.groups.length - 1 && (
            <OverviewLink p={p} i={g.links.length + c + 1} className="mt-4" />
          )}
        </div>
      ))}
      {p.feature && <FeatureCard f={p.feature} i={p.groups.length + 1} />}
    </div>
  );
}

function ColTitle({ children, i }: { children: string; i: number }) {
  return (
    <p className="mm-i mb-3 text-[12.5px] font-medium tracking-[-0.003em] text-muted" style={st(i)}>
      {children}
    </p>
  );
}

function LinkColumn({ g, col }: { g: NavGroup; col: number }) {
  return (
    <div>
      <ColTitle i={col}>{g.title}</ColTitle>
      <ul
        className={cx(
          "-mx-3",
          g.twoCol
            ? "grid grid-flow-col grid-cols-2 grid-rows-3 gap-x-6 gap-y-0.5"
            : g.primary
              ? "space-y-0.5"
              : "space-y-0",
        )}
      >
        {g.links.map((l, j) => (
          <li key={l.href + l.label} className="mm-i" style={st(col + j + 1)}>
            <Link
              href={l.href}
              className={cx(
                "mm-link group rounded-xl px-3 py-2",
                l.icon ? "flex items-center gap-3" : "block",
              )}
            >
              {l.icon && (
                <LineIcon name={l.icon} className="size-9 rounded-[11px] [&>svg]:size-[18px]" />
              )}
              <span className="min-w-0">
                <span
                  className={cx(
                    "block text-ink",
                    g.primary
                      ? "font-display text-[19px] font-semibold leading-tight tracking-[-0.018em]"
                      : "text-[15px] font-medium leading-snug tracking-[-0.01em]",
                  )}
                >
                  {l.label}
                </span>
                {l.line && (
                  <span className="mt-0.5 block text-[13px] leading-snug text-muted">{l.line}</span>
                )}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

function FeatureCard({ f, i }: { f: NonNullable<NavPanel["feature"]>; i: number }) {
  return (
    <Link
      href={f.href}
      className="mm-i mm-card group relative flex min-h-[220px] flex-col justify-end self-start overflow-hidden rounded-[22px] p-5"
      style={st(i)}
    >
      <Mascot
        pose={f.pose}
        size={104}
        alt=""
        className="mm-card-art pointer-events-none absolute end-4 top-3 size-[104px]"
      />
      <span className="relative max-w-[200px] font-display text-[17px] font-semibold leading-[1.2] tracking-[-0.016em] text-ink">
        {f.title}
      </span>
      <span className="link-more relative mt-2 text-[14px]">
        <span>{f.cta}</span>
        <Chevron />
      </span>
    </Link>
  );
}

function AppsPanel({ p, apps: a }: { p: NavPanel; apps: NonNullable<NavPanel["apps"]> }) {
  const t = useT();
  return (
    <div>
      <div className="grid grid-cols-5 gap-8 xl:gap-12">
        {a.groups.map((g, c) => (
          <Link
            key={g.title}
            href={g.href}
            className="mm-i mm-link group -mx-3 block rounded-2xl px-3 py-2.5"
            style={st(c)}
          >
            <span className="block text-[15px] font-medium tracking-[-0.01em] text-ink">
              {g.title}
            </span>
            <span className="mt-3 flex gap-1.5" aria-hidden>
              {g.apps.map((id) => (
                <AppGlyph key={id} app={id} size={34} decorative />
              ))}
            </span>
            <span className="mt-2.5 block text-[12.5px] leading-snug text-muted">
              {g.apps.map((id) => appName(t, id)).join(t("marketing.listSeparator"))}
            </span>
          </Link>
        ))}
      </div>
      <div
        className="mm-i mt-6 flex items-center justify-between gap-6 border-t border-line pt-5"
        style={st(a.groups.length)}
      >
        <p className="flex items-center gap-2.5 text-[14px] text-muted">
          <AppGlyph app="mcp" size={24} decorative />
          {a.note}
        </p>
        <OverviewLink p={p} i={0} className="!animate-none" />
      </div>
    </div>
  );
}

function DownloadPanel({ p }: { p: NavPanel }) {
  const [group] = p.groups;
  if (!group) return null;
  return (
    <div>
      <ColTitle i={0}>{group.title}</ColTitle>
      <ul className="grid grid-cols-4 gap-4">
        {group.links.map((l, j) => (
          <li key={l.label} className="mm-i" style={st(j + 1)}>
            <Link href={l.href} className="mm-card flex h-full flex-col rounded-[20px] p-5">
              <span className="mt-8 font-display text-[19px] font-semibold tracking-[-0.018em] text-ink">
                {l.label}
              </span>
              <span className="mt-1 text-[13px] leading-snug text-muted">{l.line}</span>
            </Link>
          </li>
        ))}
      </ul>
      <div className="mt-5 flex justify-end">
        <OverviewLink p={p} i={group.links.length + 1} />
      </div>
    </div>
  );
}

function OverviewLink({ p, i, className }: { p: NavPanel; i: number; className?: string }) {
  return (
    <Link
      href={p.overview.href}
      className={cx("mm-i link-more self-start text-[14px]", className)}
      style={st(i)}
    >
      <span>{p.overview.label}</span>
      <Chevron />
    </Link>
  );
}
