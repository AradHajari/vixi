import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { Rich } from "@/components/docs/rich";
import { JsonLd, breadcrumbLd } from "@/components/site/json-ld";
import { pageMetadata } from "@/lib/metadata";
import { LegalToc } from "./legal-toc";
import "@/components/docs/docs.css";

type Section = { id: string; title: string; paragraphs?: string[]; items?: string[] };
export type LegalDoc = "privacy" | "terms";

export async function legalMetadata(doc: LegalDoc): Promise<Metadata> {
  const t = await getTranslations(`legal.${doc}.meta`);
  return pageMetadata({ path: `/${doc}`, title: t("title"), description: t("description") });
}

/** Privacy policy and terms: title and date, a sticky contents rail, then numbered sections with anchors. */
export async function LegalPage({ doc }: { doc: LegalDoc }) {
  const t = await getTranslations("legal");
  const sections = t.raw(`${doc}.sections`) as Section[];
  const title = t(`${doc}.title`);
  return (
    <>
      <JsonLd data={breadcrumbLd([{ name: title, path: `/${doc}` }])} />
      <header className="border-b border-line">
        <div className="container-text pb-10 pt-14 sm:pt-20">
          <h1 className="display-1 text-ink">{title}</h1>
          <p className="mt-4 text-[15px] text-muted">{t("ui.updated", { date: t(`${doc}.updated`) })}</p>
        </div>
      </header>
      <div className="container-text grid gap-10 pb-24 pt-8 lg:grid-cols-[200px_minmax(0,1fr)] lg:gap-14 lg:pt-14">
        <LegalToc items={sections.map((s) => [s.id, s.title] as const)} label={t("ui.contents")} />
        <article className="prose-vixi legal-prose min-w-0">
          <p className="lede">{t(`${doc}.lede`)}</p>
          {sections.map((s) => (
            <section key={s.id} id={s.id} className="scroll-mt-24">
              <h2>{s.title}</h2>
              {s.items && <ul>{s.items.map((x) => <li key={x}><Rich text={x} /></li>)}</ul>}
              {s.paragraphs?.map((x) => <p key={x}><Rich text={x} /></p>)}
            </section>
          ))}
        </article>
      </div>
    </>
  );
}
