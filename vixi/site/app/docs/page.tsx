import type { Metadata } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { SearchTrigger } from "@/components/docs/docs-nav";
import { Glyph } from "@/components/docs/docs-icons";
import { DOC_GROUPS, docHref, type DocPageCopy, type DocSubKey } from "@/components/docs/nav";
import { Rich } from "@/components/docs/rich";
import { Icon, type IconName } from "@/components/marketing/icons";
import { JsonLd, breadcrumbLd } from "@/components/site/json-ld";
import { pageMetadata } from "@/lib/metadata";
import { referenceIndex } from "@/lib/reference-docs";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("docs.index.meta");
  return pageMetadata({ path: "/docs", title: t("title"), description: t("description") });
}

const TILE = "grid size-9 shrink-0 place-items-center rounded-[10px] border border-line bg-mist text-ink";
type Path = { title: string; line: string; icon: IconName; pages: DocSubKey[] };

export default async function DocsIndex() {
  const t = await getTranslations("docs");
  const page = (k: DocSubKey) => t.raw(`pages.${k}`) as DocPageCopy;
  const paths = t.raw("index.paths") as Path[];
  const brief = t.raw("index.brief") as string[];
  const popular = t.raw("index.popular") as DocSubKey[];
  return (
    <div className="docs-home prose-vixi docs-prose mx-auto max-w-[1080px] pt-8 lg:pt-14">
      <JsonLd data={breadcrumbLd([{ name: t("ui.docs"), path: "/docs" }])} />
      <h1 className="!mt-0 !text-[clamp(32px,2.4vw+20px,46px)]">{t("index.title")}</h1>
      <p className="docs-lead max-w-[640px]">{t("index.lead")}</p>
      <SearchTrigger label={t("ui.searchTheDocs")} className="mt-7 max-w-[520px]" />

      <h2>{t("index.pathsTitle")}</h2>
      <ul className="grid gap-4 md:grid-cols-3">
        {paths.map((p) => (
          <li key={p.title} className="flex flex-col rounded-[16px] border border-line p-5">
            <span className={TILE}><Icon name={p.icon} className="size-[18px]" /></span>
            <h3 className="!mb-1 !mt-4 !text-[16px] font-semibold text-ink">{p.title}</h3>
            <p className="!mb-3 text-[14px] leading-[1.5] text-muted">{p.line}</p>
            <ul className="mt-auto border-t border-line pt-2">
              {p.pages.map((k) => (
                <li key={k}><Link href={docHref(k)} className="docs-row docs-plain">{page(k).nav}<Glyph name="arrow" className="size-3.5" /></Link></li>
              ))}
            </ul>
          </li>
        ))}
      </ul>

      <h2>{t("index.browseTitle")}</h2>
      <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {DOC_GROUPS.map((g) => {
          const subs = g.pages.filter((k): k is DocSubKey => k !== "overview");
          return (
            <li key={g.key} className="flex flex-col rounded-[16px] border border-line p-5">
              <div className="flex items-center gap-3">
                <span className={TILE}><Icon name={g.icon} className="size-[18px]" /></span>
                <h3 className="!m-0 !text-[16px] font-semibold text-ink">{t(`groups.${g.key}.title`)}</h3>
              </div>
              <p className="!mb-3 !mt-3 text-[14px] leading-[1.5] text-muted">{t(`groups.${g.key}.line`)}</p>
              <ul className="border-t border-line pt-2">
                {subs.map((k) => (
                  <li key={k}><Link href={docHref(k)} className="docs-link docs-plain">{page(k).nav}</Link></li>
                ))}
              </ul>
            </li>
          );
        })}
      </ul>

      <h2>{t("reference.title")}</h2>
      <p className="max-w-[640px] text-muted">{t("reference.line")}</p>
      <ul className="grid gap-x-7 sm:grid-cols-2 lg:grid-cols-4">
        {referenceIndex().sections.filter((s) => s.pages.length).map((s) => (
          <li key={s.prefix} className="border-b border-line">
            <Link href={`/docs/${s.pages[0]!.slug}`} className="docs-row docs-plain min-h-[52px]">{s.title}<Glyph name="arrow" className="size-3.5" /></Link>
          </li>
        ))}
      </ul>

      <h2>{t("index.popularTitle")}</h2>
      <ul className="grid gap-x-7 sm:grid-cols-2">
        {popular.map((k) => (
          <li key={k} className="border-b border-line">
            <Link href={docHref(k)} className="docs-plain group flex min-h-[67px] items-center gap-4 py-3">
              <span className="min-w-0 flex-1">
                <span className="block text-[14.5px] font-medium text-ink">{page(k).title}</span>
                <span className="mt-0.5 block truncate text-[13px] text-muted">{page(k).description}</span>
              </span>
              <Glyph name="arrow" className="size-3.5 text-faint transition-transform group-hover:translate-x-0.5 group-hover:text-ink" />
            </Link>
          </li>
        ))}
      </ul>

      <h2>{t("index.briefTitle")}</h2>
      <div className="max-w-[740px]">
        {brief.map((b) => <p key={b}><Rich text={b} /></p>)}
      </div>
    </div>
  );
}
