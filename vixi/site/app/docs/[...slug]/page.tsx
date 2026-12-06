import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Glyph } from "@/components/docs/docs-icons";
import { Toc } from "@/components/docs/toc";
import { JsonLd, breadcrumbLd } from "@/components/site/json-ld";
import { pageMetadata } from "@/lib/metadata";
import { referenceIndex, referencePage, referenceSlugs } from "@/lib/reference-docs";
import { UPSTREAM_AUTHOR, UPSTREAM_NAME, UPSTREAM_URL } from "@/lib/site";

type Props = { params: Promise<{ slug: string[] }> };

/** Reference pages rendered from upstream's docs (scripts/reference-docs.mjs). The guide pages in app/docs win. */
export const dynamicParams = false;
export function generateStaticParams() {
  return referenceSlugs().map((s) => ({ slug: s.split("/") }));
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const key = slug.join("/");
  const page = referencePage(key);
  if (!page) return {};
  const canonical = `/docs/${page.slug}`;
  return pageMetadata({ path: canonical, title: page.title, description: page.description || page.title, noindex: Boolean(page.excluded) || canonical !== `/docs/${key}` });
}

export default async function ReferenceDocPage({ params }: Props) {
  const { slug } = await params;
  const page = referencePage(slug.join("/"));
  if (!page) notFound();
  const t = await getTranslations("docs");
  const section = referenceIndex().sections.find((s) => s.prefix === page.prefix);
  const sectionHref = section?.pages[0] ? `/docs/${section.pages[0].slug}` : "/docs";
  const order = section?.pages ?? [];
  const at = order.findIndex((p) => p.slug === page.slug);
  const prev = at > 0 ? order[at - 1] : undefined;
  const next = at >= 0 ? order[at + 1] : undefined;
  return (
    <div className="grid min-w-0 min-[1200px]:grid-cols-[minmax(0,1fr)_200px] min-[1200px]:gap-12">
      <JsonLd data={breadcrumbLd([{ name: t("ui.docs"), path: "/docs" }, { name: page.title, path: `/docs/${page.slug}` }])} />
      <div className="min-w-0 pt-6 lg:pt-10">
        <div className="mx-auto max-w-[740px] min-[1200px]:mx-0">
          <article className="prose-vixi docs-prose docs-reference">
            <header className="mb-2">
              <nav aria-label={t("ui.breadcrumb")} className="hidden lg:block">
                <ol className="!m-0 flex list-none flex-wrap items-center gap-1.5 !p-0 text-[13px] text-muted">
                  <li className="!m-0"><Link href="/docs" className="docs-crumb">{t("ui.docs")}</Link></li>
                  <li aria-hidden className="!m-0 text-faint"><Glyph name="chevron" className="size-3" /></li>
                  <li className="!m-0"><Link href={sectionHref} className="docs-crumb">{page.section}</Link></li>
                </ol>
              </nav>
              <h1>{page.title}</h1>
              {page.description && !page.excluded && <p className="docs-lead">{page.description}</p>}
            </header>
            {page.excluded ? (
              <>
                <p>{t("reference.excluded")}</p>
                <p className="text-muted">{page.excluded}</p>
                <p><Link href="/docs">{t("reference.backToDocs")}</Link></p>
              </>
            ) : (
              <>
                {page.toc.length > 1 && <div className="min-[1200px]:hidden"><Toc items={page.toc} label={t("ui.onThisPage")} inline /></div>}
                <div dangerouslySetInnerHTML={{ __html: page.html }} />
              </>
            )}
            <p className="docs-credit">
              {t.rich("reference.credit", { upstream: (c) => <a href={UPSTREAM_URL}>{c}</a>, name: UPSTREAM_NAME, author: UPSTREAM_AUTHOR })}
            </p>
          </article>
          {(prev || next) && (
            <nav aria-label={t("ui.prevNext")} className="mt-14 grid gap-3 border-t border-line pt-8 sm:grid-cols-2">
              {prev && (
                <Link href={`/docs/${prev.slug}`} rel="prev" className="group flex min-h-[76px] flex-col justify-center rounded-[14px] border border-line px-5 py-4 transition-colors hover:border-[var(--faint)] hover:bg-mist">
                  <span className="flex items-center gap-1.5 text-[12.5px] text-muted"><Glyph name="arrow" className="size-3.5 rotate-180" />{t("ui.previous")}</span>
                  <span className="mt-1 text-[15px] font-medium text-ink">{prev.label}</span>
                </Link>
              )}
              {next && (
                <Link href={`/docs/${next.slug}`} rel="next" className="group flex min-h-[76px] flex-col items-end justify-center rounded-[14px] border border-line px-5 py-4 text-end transition-colors hover:border-[var(--faint)] hover:bg-mist sm:col-start-2">
                  <span className="flex items-center gap-1.5 text-[12.5px] text-muted">{t("ui.next")}<Glyph name="arrow" className="size-3.5" /></span>
                  <span className="mt-1 text-[15px] font-medium text-ink">{next.label}</span>
                </Link>
              )}
            </nav>
          )}
        </div>
      </div>
      {!page.excluded && page.toc.length > 1 && <aside className="hidden min-[1200px]:block"><Toc items={page.toc} label={t("ui.onThisPage")} /></aside>}
    </div>
  );
}
