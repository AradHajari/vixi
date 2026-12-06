import type { ReactNode } from "react";
import { DocsNav } from "@/components/docs/docs-nav";
import { navModel } from "@/components/docs/docs-page";
import "@/components/docs/docs.css";

/** Every docs page: the sidebar (a drawer on phones) beside the page. */
export default async function DocsLayout({ children }: { children: ReactNode }) {
  const model = await navModel();
  return (
    <div className="docs bg-paper">
      <div className="mx-auto w-full max-w-[1440px] px-[var(--gutter)] pb-20 lg:grid lg:grid-cols-[260px_minmax(0,1fr)] lg:gap-10 lg:pb-28 xl:gap-14">
        <DocsNav model={model} />
        <div className="min-w-0">{children}</div>
      </div>
    </div>
  );
}
