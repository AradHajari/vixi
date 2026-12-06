import Link from "@vixi/ui/components/i18n/link";
import { AuthBrandPanel } from "@vixi/ui/components/brand/auth-panel";
import { Logo, SkipLink } from "@/components/site-chrome";
import { ThemeToggle } from "@vixi/ui/components/ui";
import { LanguageSwitcher } from "@/components/i18n/language-switcher";
import { getT } from "@/lib/i18n/server";
import "./auth-controls.css";

/** Each page adds its own Suspense + NextSearchParams (components/auth-page.tsx), so it can give a server-rendered fallback. */
export default async function AuthLayout({ children }: { children: React.ReactNode }) {
  const t = await getT();
  return (
    <div className="flex min-h-dvh flex-col bg-canvas">
      <SkipLink />
      <header className="flex h-16 items-center justify-between px-[var(--gutter)] lg:px-10">
        <Logo />
        <div className="flex items-center gap-1"><LanguageSwitcher /><ThemeToggle className="text-ink/70 hover:text-ink" /></div>
      </header>
      <main id="main" className="flex flex-1 flex-col items-center px-[var(--gutter)] pb-12 pt-2 sm:pt-6">
        {children}
        <AuthBrandPanel tagline={t("brand.tagline")} body={t("auth.layout.body")} />
      </main>
      <footer className="flex justify-center gap-5 pb-6 text-[12.5px] text-faint-text">
        <Link href="/privacy" className="hover:text-ink">{t("auth.layout.privacy")}</Link>
        <Link href="/terms" className="hover:text-ink">{t("auth.layout.terms")}</Link>
        <Link href="/status" className="hover:text-ink">{t("auth.layout.status")}</Link>
      </footer>
    </div>
  );
}
