import type { ReactNode } from "react";
import { DocsNav } from "@/components/docs/docs-nav";
import "@/components/pages/pages.css";
import "@/components/docs/docs.css";

/** The docs shell: sidebar and search around every /docs page. */
export default function DocsLayout({ children }: { children: ReactNode }) {
  return (
    <div className="docs bg-paper">
      <div className="mx-auto w-full max-w-[1440px] px-[var(--gutter)] pb-20 lg:grid lg:grid-cols-[260px_minmax(0,1fr)] lg:gap-10 xl:gap-14 lg:pb-28">
        <DocsNav />
        <div className="min-w-0">{children}</div>
      </div>
    </div>
  );
}
