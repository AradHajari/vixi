import type { CSSProperties, ReactNode } from "react";
import Link from "@vixi/ui/components/i18n/link";
import { CopyButton } from "@vixi/ui/components/copy-button";
import { cx } from "@vixi/ui/lib/cx";
import { pageMetadata } from "@/lib/i18n/metadata";
import { paramLocale } from "@/lib/i18n/params";
import { getLocale, getT } from "@/lib/i18n/server";
import { Toc } from "./docs-nav";
import { Icon } from "./icons";
import { DOCS, DOC_GROUPS, DOC_ORDER, navLabel, type DocKey } from "./nav";
import { oss } from "./strings";

/** Metadata for one docs page (its text is English in every locale). */
export const docMetadata = (key: DocKey) => async ({ params }: { params: Promise<{ locale: string }> }) => {
  const locale = await paramLocale(params);
  const p = DOCS[key]!;
  // A page's own openGraph replaces the section's, so every docs page names the docs picture (opengraph-image.tsx) itself.
  return pageMetadata({ locale, path: p.href, title: p.title, description: p.description, image: DOCS_IMAGE(locale) });
};

/** The docs section's share picture (docs/opengraph-image.tsx), served at a fixed address by docs/share/opengraph-image/route.ts. */
export const DOCS_IMAGE = (locale: string) => ({ url: `/${locale}/docs/share/opengraph-image`, width: 1200, height: 630, alt: "Vixi AI docs and help: Vixi reading a book." });

/** On non-English pages: says that the guide itself is in English. */
export async function EnglishOnly() {
  if ((await getLocale()) === "en") return null;
  return (
    <p role="note" className="mb-6 flex items-center gap-2.5 rounded-[12px] border border-line bg-mist px-3.5 py-2.5 text-[14px] text-muted">
      <Icon name="info" className="size-4" />{oss(await getT(), "docs.englishOnly")}
    </p>
  );
}

const tocOf = (page: DocKey) => DOCS[page]!.sections.map((x) => [x.id, x.title] as const);

/** A docs subpage: breadcrumbs, title, lead, article, contents and previous/next. */
export function DocPage({ page, children }: { page: DocKey; children: ReactNode }) {
  const p = DOCS[page]!;
  const group = DOC_GROUPS.find((g) => g.pages.includes(page))!;
  const toc = tocOf(page);
  return (
    <div className="grid min-w-0 min-[1200px]:grid-cols-[minmax(0,1fr)_200px] min-[1200px]:gap-12 2xl:gap-16">
      <div className="min-w-0 pt-6 lg:pt-10">
        <div className="mx-auto max-w-[740px] min-[1200px]:mx-0">
          <EnglishOnly />
          <article lang="en" dir="ltr" className="prose-tavix docs-prose">
            <header className="docs-header">
              <nav aria-label="Breadcrumb" className="docs-crumbs hidden lg:block">
                <ol className="flex flex-wrap items-center gap-1.5 text-[13px] text-muted">
                  <li><Link href="/docs" className="docs-crumb">Docs</Link></li>
                  <li aria-hidden className="text-faint"><Icon name="chevron" className="size-3" /></li>
                  <li><Link href={DOCS[group.pages[0]!]!.href} className="docs-crumb">{group.title}</Link></li>
                </ol>
              </nav>
              <h1>{p.title}</h1>
              <p className="docs-lead">{p.lead}</p>
            </header>
            <div className="min-[1200px]:hidden"><Toc items={toc} inline /></div>
            {children}
          </article>
          <PrevNext page={page} />
        </div>
      </div>
      <aside className="hidden min-[1200px]:block"><Toc items={toc} /></aside>
    </div>
  );
}

function PrevNext({ page }: { page: DocKey }) {
  const i = DOC_ORDER.indexOf(page);
  const card = (key: DocKey | undefined, label: string, next = false) => key && (
    <Link href={DOCS[key]!.href} rel={next ? "next" : "prev"}
      className={cx("group flex min-h-[76px] flex-col justify-center rounded-[14px] border border-line px-5 py-4 transition-colors hover:border-[var(--faint)] hover:bg-mist", next && "items-end text-end sm:col-start-2")}>
      <span className="flex items-center gap-1.5 text-[12.5px] text-muted">
        {!next && <span className="rotate-180 transition-transform group-hover:-translate-x-0.5"><Icon name="arrow" className="size-3.5" /></span>}
        {label}
        {next && <span className="transition-transform group-hover:translate-x-0.5"><Icon name="arrow" className="size-3.5" /></span>}
      </span>
      <span className="mt-1 text-[15px] font-medium text-ink">{navLabel(key)}</span>
    </Link>
  );
  return (
    <nav aria-label="Previous and next pages" lang="en" dir="ltr" className="mt-14 grid gap-3 border-t border-line pt-8 sm:grid-cols-2">
      {card(DOC_ORDER[i - 1], "Previous")}
      {card(DOC_ORDER[i + 1], "Next", true)}
    </nav>
  );
}

/** One section. Its title comes from nav.ts, so search, contents and the page always agree. */
export function Sec({ page, id, children }: { page: DocKey; id: string; children: ReactNode }) {
  const section = DOCS[page]!.sections.find((x) => x.id === id);
  if (!section) throw new Error(`docs: ${page} has no section "${id}" in nav.ts`);
  return (
    <section id={id} className="scroll-mt-32 lg:scroll-mt-20">
      <h2><a href={`#${id}`} className="docs-anchor">{section.title}<Icon name="link" className="docs-anchor-icon size-4" /></a></h2>
      {children}
    </section>
  );
}

/** A code block with its language and a copy button. Shell is the default. */
export function Code({ children, label = "Copy code", lang = "Shell" }: { children: string; label?: string; lang?: string }) {
  return (
    <div dir="ltr" className="docs-code my-5">
      <div className="flex h-10 items-center justify-between border-b border-white/[.08] ps-4 pe-1.5">
        <span className="font-mono text-[12px] text-white/55">{lang}</span>
        <CopyButton text={children} label={label} className="min-h-7 rounded-[7px] px-2.5 text-[12.5px] font-medium text-white/70 transition-colors hover:bg-white/10 hover:text-white" />
      </div>
      <pre tabIndex={0} aria-label={`${lang} code`} className="docs-noscroll overflow-x-auto px-4 py-3.5 font-mono text-[13px] leading-[1.7]"><code>{children}</code></pre>
    </div>
  );
}

export function Note({ title, children }: { title: string; children: ReactNode }) {
  return (
    <aside className="docs-note">
      <Icon name="info" className="mt-[3px] size-[18px] text-iris" />
      <div className="min-w-0 [&>:last-child]:!mb-0">
        <p className="!mb-1 font-semibold text-ink">{title}</p>
        {children}
      </div>
    </aside>
  );
}

/** A table that scrolls inside its own box; on phones each row becomes a small card. The first column is each row's heading. */
export function Table({ label, head, rows, min = 560 }: { label: string; head: ReactNode[]; rows: ReactNode[][]; min?: number }) {
  return (
    <div role="region" aria-label={label} tabIndex={0} className="docs-scroll docs-table-box my-6">
      <table className="docs-table" style={{ "--min": `${min}px` } as CSSProperties}>
        <thead><tr>{head.map((h, i) => <th key={i} scope="col">{h}</th>)}</tr></thead>
        <tbody>
          {rows.map((r, i) => <tr key={i}>{r.map((c, j) => (j ? <td key={j} data-label={typeof head[j] === "string" ? head[j] : undefined}>{c}</td> : <th key={j} scope="row">{c}</th>))}</tr>)}
        </tbody>
      </table>
    </div>
  );
}

export function Ext({ href, children }: { href: string; children: ReactNode }) {
  return <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>;
}
