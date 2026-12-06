"use client";
import Link from "@vixi/ui/components/i18n/link";
import { usePathname } from "@vixi/ui/components/i18n/provider";
import { useEffect, useState } from "react";
import { TavixLogo } from "@vixi/ui/components/brand/logo";
import { Mascot } from "@vixi/ui/components/brand/mascot";
import { LanguageSwitcher } from "@/components/i18n/language-switcher";
import { useT } from "@vixi/ui/components/i18n/provider";
import { USE_CASES, hrefForUseCase } from "@vixi/ui/lib/brand";
import { AUDIENCES, audienceHref } from "@/lib/audiences";
import { MegaNav, MegaScrim, MegaSheet, useMegaMenu } from "./nav/mega-menu";
import { MobileMenu } from "./nav/mobile-menu";
import { REPO_URL } from "@/components/docs/constants";
import { oss } from "@/components/docs/strings";
import { ThemeToggle, cx } from "@vixi/ui/components/ui";

/** Vixi AI lockup linking home (also used by the auth layout). */
export function Logo({ className, size = 20 }: { className?: string; size?: number }) {
  const t = useT("header");
  return (
    <Link href="/" dir="ltr" className={cx("hit inline-flex min-h-11 items-center rounded-md", className)} aria-label={t("home")}>
      <TavixLogo size={size} label="Vixi AI" />
    </Link>
  );
}

/** "Skip to content": the first stop on every page; visible only while focused. */
export function SkipLink() {
  const t = useT("common");
  return (
    <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:start-4 focus:top-4 focus:z-50 focus:rounded-full focus:bg-ink focus:px-4 focus:py-2.5 focus:text-[14px] focus:font-medium focus:text-ink-fg">
      {t("skipToContent")}
    </a>
  );
}

/** True while the header strip's midline (28px) sits over a section marked data-header-tone="dark". */
function useOverDark(path: string) {
  const [over, setOver] = useState(false);
  useEffect(() => {
    const bands = document.querySelectorAll<HTMLElement>('[data-header-tone="dark"]');
    setOver(false);
    if (!bands.length) return;
    let raf = 0;
    const check = () => {
      raf = 0;
      setOver([...bands].some((b) => { const r = b.getBoundingClientRect(); return r.top < 28 && r.bottom > 28; }));
    };
    const onScroll = () => { if (!raf) raf = requestAnimationFrame(check); };
    check();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll, { passive: true });
    return () => { window.removeEventListener("scroll", onScroll); window.removeEventListener("resize", onScroll); cancelAnimationFrame(raf); };
  }, [path]);
  return over;
}

export function SiteHeader() {
  const [open, setOpen] = useState(false);
  const t = useT("header");
  const path = usePathname();
  const overDark = useOverDark(path);
  const mm = useMegaMenu(path);
  const flyout = !!mm.open && !open;
  useEffect(() => setOpen(false), [path]);
  useEffect(() => {
    if (!open) return;
    const prev = document.documentElement.style.overflow;
    document.documentElement.style.overflow = "hidden";
    // The sheet covers the page: keep Tab (and screen readers) inside the header while it is open.
    const behind = [...document.querySelectorAll<HTMLElement>("body > *")].filter((el) => !el.contains(document.querySelector(".site-bar")) && !["SCRIPT", "NEXT-ROUTE-ANNOUNCER"].includes(el.tagName));
    for (const el of behind) el.inert = true;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    const mq = matchMedia("(min-width: 1024px)");
    const onMq = () => { if (mq.matches) setOpen(false); };
    window.addEventListener("keydown", onKey);
    mq.addEventListener("change", onMq);
    return () => { for (const el of behind) el.inert = false; document.documentElement.style.overflow = prev; window.removeEventListener("keydown", onKey); mq.removeEventListener("change", onMq); };
  }, [open]);
  const tone = overDark && !open ? "dark" : undefined;

  return (
    <header className="sticky top-0 z-40">
      <MegaScrim m={mm} />
      {/* Over a dark band the bar re-scopes the dark tokens (light text, white mark, white "Get Vixi"), like apple.com over its dark product sections.
          The blur never toggles (only colours ease), so the bar never jumps when its tone changes. */}
      <div
        data-theme={tone}
        className={cx(
          "site-bar relative z-10 border-b backdrop-blur-xl backdrop-saturate-150 transition-[background-color,border-color] duration-200 ease-out",
          open ? "border-transparent bg-paper" : flyout ? "border-transparent bg-[var(--mm-bg)]" : overDark ? "border-white/[.08] bg-[rgba(11,11,16,0.72)]" : "border-line/70 bg-[var(--header-bg)]",
        )}
      >
        <div className="container-wide grid h-14 grid-cols-[1fr_auto_1fr] items-center gap-2 lg:gap-6">
          <Logo className="col-start-1 -ms-0.5 justify-self-start" />
          <MegaNav m={mm} className="col-start-2 hidden lg:block" />
          <div className="col-start-3 flex items-center justify-self-end gap-1 sm:gap-2" data-mm-after>
            <a href={REPO_URL} target="_blank" rel="noopener noreferrer" aria-label="GitHub" className="hidden size-11 items-center justify-center rounded-full text-ink/70 hover:text-ink sm:inline-flex lg:hidden xl:inline-flex">
              <svg viewBox="0 0 16 16" className="size-[18px]" fill="currentColor" aria-hidden><path d="M8 0a8 8 0 0 0-2.53 15.59c.4.07.55-.17.55-.38v-1.49c-2.23.48-2.7-.95-2.7-.95-.36-.92-.89-1.17-.89-1.17-.73-.5.05-.49.05-.49.8.06 1.23.83 1.23.83.72 1.22 1.87.87 2.33.66.07-.52.28-.87.5-1.07-1.77-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.01.08-2.11 0 0 .67-.21 2.2.82a7.6 7.6 0 0 1 4 0c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.91.08 2.11.51.56.82 1.28.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48v2.2c0 .21.15.46.55.38A8 8 0 0 0 8 0Z" /></svg>
            </a>
            <LanguageSwitcher />
            <ThemeToggle className="text-ink/70 hover:text-ink" />
            <Link href="https://app.tavix.dev/sign-in" className="btn-pill btn-pill-ghost btn-pill-sm hidden text-ink/80 sm:inline-flex">{t("signIn")}</Link>
            <Link href="https://app.tavix.dev/sign-up" className="btn-pill btn-pill-primary btn-pill-sm ms-1 hidden sm:inline-flex">{t("getTuti")}</Link>
            <button
              type="button"
              className="-me-2 ms-1 inline-flex size-11 items-center justify-center rounded-full text-ink transition hover:bg-mist lg:hidden"
              aria-expanded={open}
              aria-controls="mobile-nav"
              aria-label={open ? t("closeMenu") : t("openMenu")}
              onClick={() => setOpen((o) => !o)}
            >
              <svg viewBox="0 0 24 24" className="size-[22px]" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden>
                <path className="origin-center [transform-box:fill-box] transition-transform duration-300 ease-[var(--ease-tavix)]" style={{ transform: open ? "translateY(3.5px) rotate(45deg)" : "none" }} d="M5 8.5h14" />
                <path className="origin-center [transform-box:fill-box] transition-transform duration-300 ease-[var(--ease-tavix)]" style={{ transform: open ? "translateY(-3.5px) rotate(-45deg)" : "none" }} d="M5 15.5h14" />
              </svg>
            </button>
          </div>
        </div>
      </div>
      <MegaSheet m={mm} tone={tone} />
      <MobileMenu open={open} path={path} onClose={() => setOpen(false)} />
    </header>
  );
}

type FooterColumn = { title: string; links: Array<[string, string]> };

function footerColumns(t: ReturnType<typeof useT>): FooterColumn[] {
  const f = t.sub("footer");
  return [
    { title: f("product"), links: [[f("features"), "/#features"], [f("useCases"), "/use-cases"], [f("integrations"), "/integrations"], [f("pricing"), "/pricing"], [f("download"), "/downloads"], [f("webApp"), "https://app.tavix.dev"]] },
    { title: f("tutiFor"), links: [...AUDIENCES.map((a) => [t(`audiences.${a.slug}.label`), audienceHref(a.slug)] as [string, string]), [f("education"), "/education"], [f("work"), "/enterprise"]] },
    { title: f("useCases"), links: [...USE_CASES.slice(0, 5).map((u) => [t(`useCases.${u.slug}.title`), hrefForUseCase(u.slug)] as [string, string]), [f("allUseCases"), "/use-cases"]] },
    { title: f("enterprise"), links: [[f("entOverview"), "/enterprise"], [t("nav.enterprise.ask.label"), "/enterprise#ask"], [t("nav.enterprise.delegate.label"), "/enterprise#delegate"], [t("nav.enterprise.safe.label"), "/enterprise#safe"], [t("nav.enterprise.control.label"), "/enterprise#control"], [t("nav.enterprise.comply.label"), "/enterprise#comply"], [t("nav.enterprise.security.label"), "/enterprise/security"], [t("nav.enterprise.selfhost.label"), "/enterprise/self-hosting"], [f("entPricing"), "/pricing#work"], [f("entSecurity"), "/trust"], [f("entContact"), "/enterprise#contact"]] },
    { title: f("company"), links: [[f("about"), "/about"], [f("security"), "/security"], [f("trust"), "/trust"], [f("brand"), "/brand"], [f("status"), "/status"]] },
    { title: oss(t, "nav.docs.group"), links: [[f("docs"), "/docs"], [oss(t, "nav.docs.capabilities"), "/docs/what-is-vixi#capabilities"], [oss(t, "nav.docs.selfHost"), "/docs/self-hosting"], [oss(t, "nav.docs.benchmarks"), "/docs/benchmarks"], [oss(t, "nav.docs.github"), REPO_URL]] },
    { title: f("help"), links: [[f("gettingStarted"), "/docs/quickstart"], [f("support"), "/support"], [f("privacy"), "/privacy"], [f("terms"), "/terms"], [f("deleteAccount"), "/delete-account"]] },
  ];
}

/** Pages that already close with a CTA mascot; the footer's peeking Vixi would be a second one. */
const CLOSES_WITH_MASCOT = (path: string) => path === "/" || path === "/about" || path.startsWith("/use-cases/");

/** `peek={false}` drops the peeking Vixi (e.g. the 404, which has its own). */
export function SiteFooter({ peek = true }: { peek?: boolean }) {
  const t = useT();
  const path = usePathname();
  const showPeek = peek && !CLOSES_WITH_MASCOT(path ?? "");
  return (
    <footer className="bg-mist text-[12.5px] leading-[1.45] text-muted">
      <div className="container-wide pt-12 sm:pt-14">
        <div className="border-b border-line pb-6">
          <Logo size={18} />
          <p className="mt-3 max-w-[560px] text-[13px] leading-[1.5]">{t("footer.blurb")}</p>
          <p className="mt-2 max-w-[560px] text-[13px] leading-[1.5]">{t.rich("footer.credit", { link: (c) => <a href="https://github.com/NousResearch/hermes-agent" className="underline underline-offset-2 transition-colors hover:text-ink">{c}</a> })}</p>
        </div>
        <div className="grid grid-cols-2 gap-x-6 gap-y-9 py-9 sm:grid-cols-3 lg:grid-cols-7">
          {footerColumns(t).map((c) => (
            <div key={c.title}>
              <h2 className="mb-1 text-[12.5px] font-semibold text-ink sm:mb-3">{c.title}</h2>
              <ul>
                {c.links.map(([label, href]) => (
                  <li key={href}><Link href={href} className="flex min-h-11 items-center transition-colors hover:text-ink hover:underline hover:underline-offset-2">{label}</Link></li>
                ))}
              </ul>
            </div>
          ))}
        </div>
        <div className="relative flex flex-col gap-1 border-t border-line pb-8 pe-24 pt-5 sm:flex-row sm:items-center sm:gap-6">
          <p>{t("footer.copyright", { year: new Date().getFullYear() })}</p>
          <p className="flex items-center gap-2">
            <span aria-hidden className="inline-block size-1.5 rounded-full bg-[var(--success)]" />
            {t("footer.freeBeta")}
          </p>
          <LanguageSwitcher variant="footer" className="sm:ms-auto" />
          {/* Also hidden by globals.css on any page that marks its closing mascot with [data-cta-mascot]. */}
          {showPeek && <Mascot pose="peek" size={84} alt="" className="footer-peek pointer-events-none absolute end-0 -top-[69px]" />}
        </div>
      </div>
    </footer>
  );
}
