import Link from "next/link";
import type { ReactNode } from "react";
import { Wordmark } from "@/components/logo";
import { ThemeToggle } from "@/components/theme-toggle";

/** The public page's frame: brand header, the content, a quiet footer. */
export function ShareShell({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-dvh flex flex-col">
      <header className="sticky top-0 z-10 border-b border-line bg-paper/80 backdrop-blur-xl">
        <div className="mx-auto max-w-[820px] flex items-center gap-3 px-4 sm:px-6 h-14">
          <a href="https://tavix.dev" aria-label="Vixi AI">
            <Wordmark size={18} />
          </a>
          <span className="muted text-[14px]">Shared</span>
          <div className="ml-auto">
            <ThemeToggle />
          </div>
        </div>
      </header>
      <main className="flex-1 mx-auto w-full max-w-[820px] px-4 sm:px-6 py-10 sm:py-14">{children}</main>
      <footer className="border-t border-line px-5 sm:px-8 py-6 text-[13px] muted flex flex-wrap gap-x-5 gap-y-2 justify-center">
        <span>A read-only copy shared from Vixi. Its owner can turn this link off at any time.</span>
        <a className="hover:underline" href="https://tavix.dev">
          Get Vixi
        </a>
        <a className="hover:underline" href="mailto:support@tavix.dev?subject=Report%20a%20shared%20link">
          Report
        </a>
      </footer>
    </div>
  );
}

export function Unavailable({ expired }: { expired: boolean }) {
  return (
    <ShareShell>
      <div className="card text-center max-w-[520px] mx-auto rise" data-testid="share-unavailable">
        <h1 className="display text-[28px] mb-2">{expired ? "This link has expired" : "This link isn't available"}</h1>
        <p className="muted">
          {expired ? "Ask the person who shared it for a new link." : "Its owner stopped sharing it, or the address is wrong."}
        </p>
        <Link href="/" className="btn btn-secondary mt-6">
          Go to Vixi
        </Link>
      </div>
    </ShareShell>
  );
}
