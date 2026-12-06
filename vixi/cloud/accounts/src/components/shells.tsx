import Link from "next/link";
import type { ReactNode } from "react";
import { Wordmark } from "./logo";
import { SignOutButton } from "./sign-out-button";
import { ThemeToggle } from "./theme-toggle";

/** Centered single-card layout for sign in, sign up and the email steps. */
export function AuthShell({ title, subtitle, children }: { title: string; subtitle?: ReactNode; children: ReactNode }) {
  return (
    <div className="min-h-dvh flex flex-col">
      <header className="flex items-center justify-between px-5 sm:px-8 h-16">
        <Link href="/" aria-label="Vixi AI home">
          <Wordmark size={18} />
        </Link>
        <ThemeToggle />
      </header>
      <main className="flex-1 flex items-start sm:items-center justify-center px-4 pb-16 pt-6 sm:pt-0">
        <div className="w-full max-w-[420px] rise">
          <h1 className="display text-[32px] sm:text-[36px] mb-2">{title}</h1>
          {subtitle ? <p className="muted mb-8">{subtitle}</p> : <div className="mb-8" />}
          {children}
        </div>
      </main>
      <footer className="px-5 sm:px-8 py-6 text-[13px] muted flex gap-5 justify-center">
        <a className="hover:underline" href="https://tavix.dev/privacy">Privacy</a>
        <a className="hover:underline" href="https://tavix.dev/terms">Terms</a>
        <a className="hover:underline" href="mailto:support@tavix.dev">Help</a>
      </footer>
    </div>
  );
}

const NAV = [
  { href: "/", label: "Home" },
  { href: "/account", label: "Account" },
  { href: "/billing", label: "Billing" },
  { href: "/org", label: "Team" },
  { href: "/connections", label: "Apps" },
  { href: "/devices", label: "Devices" },
  { href: "/links", label: "Shared links" },
] as const;

/** Signed-in layout: translucent header, the account sections, then the page. */
export function AppShell({ active, children }: { active: (typeof NAV)[number]["href"]; children: ReactNode }) {
  return (
    <div className="min-h-dvh flex flex-col">
      <header className="sticky top-0 z-10 border-b border-line bg-paper/80 backdrop-blur-xl">
        <div className="mx-auto max-w-[980px] flex items-center gap-2 px-4 sm:px-6 h-14">
          <Link href="/" aria-label="Vixi AI home" className="mr-3 sm:mr-6">
            <Wordmark size={18} />
          </Link>
          <nav aria-label="Account sections" className="flex gap-0.5 overflow-x-auto">
            {NAV.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active === item.href ? "page" : undefined}
                className={`px-3 py-1.5 rounded-full text-[14px] whitespace-nowrap ${
                  active === item.href ? "bg-mist font-medium" : "muted hover:text-ink"
                }`}
              >
                {item.label}
              </Link>
            ))}
          </nav>
          <div className="ml-auto flex items-center">
            <ThemeToggle />
            <SignOutButton />
          </div>
        </div>
      </header>
      <main className="flex-1 mx-auto w-full max-w-[980px] px-4 sm:px-6 py-10 sm:py-14">{children}</main>
    </div>
  );
}

export function Section({ title, description, children }: { title: string; description?: ReactNode; children: ReactNode }) {
  return (
    <section className="card mb-6" aria-label={title}>
      <h2 className="display text-[22px] mb-1">{title}</h2>
      {description ? <p className="muted text-[15px] mb-6">{description}</p> : <div className="mb-4" />}
      {children}
    </section>
  );
}
