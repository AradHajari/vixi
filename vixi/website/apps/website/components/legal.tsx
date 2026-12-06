import { SideNav } from "@/components/pages/side-nav";
import { Fragment } from "react";
import { renderRich } from "@vixi/ui/lib/i18n/format";
import { getLocale, getT } from "@/lib/i18n/server";
import "@/components/pages/pages.css";

/** A legal page's sections, in order: the anchor id (stable across locales) and its copy under `<ns>.sections.<id>`. */
export type LegalSection = { title: string; items?: string[]; paragraphs?: string[] };

/**
 * Long-form legal page: 980 px measure and a sticky table of contents on desktop. The legal text is English only for now
 * (every locale file carries the same English copy until counsel-approved translations exist), so other locales show a note.
 * `ns` is the page's namespace (privacy, terms): title, updated, lede and sections.<id>.{title, items[], paragraphs[]}.
 * Items and paragraphs may use <b>…</b>.
 */
export async function LegalPage({ ns, ids }: { ns: "privacy" | "terms" | "deleteAccount"; ids: readonly string[] }) {
  const t = await getT();
  const locale = await getLocale();
  const p = t.sub(ns);
  const l = t.sub("legal");
  const sections = ids.map((id) => [id, p.raw<LegalSection>(`sections.${id}`)] as const);
  const toc = sections.map(([id, s]) => [id, s.title] as const);
  const rich = (text: string) => renderRich(text, { b: (c) => <strong>{c}</strong> });
  return (
    <div className="bg-paper">
      <header className="border-b border-line">
        <div className="container-text pb-10 pt-14 sm:pt-20 lg:pb-14">
          {/* Long single words (de "Datenschutzerklärung", ru "конфиденциальности") are wider than a phone at the display size:
              hyphenate them (the page sets lang) and break as a last resort, so the page never scrolls sideways. */}
          <h1 className="display-1 hyphens-auto [overflow-wrap:anywhere]">{p("title")}</h1>
          <p className="mt-5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[15px] text-muted">
            <span>{l("updated", { date: p("updated") })}</span>
            {locale !== "en" && (
              <>
                <span aria-hidden className="text-line">·</span>
                <span role="note">{l("englishOnly")}</span>
              </>
            )}
          </p>
        </div>
      </header>
      <div className="container-text grid gap-10 pb-24 pt-8 lg:grid-cols-[200px_minmax(0,1fr)] lg:gap-14 lg:pb-32 lg:pt-14">
        <SideNav items={toc} label={l("contents")} title={l("contents")} />
        <article className="prose-tavix min-w-0">
          <p className="lede">{p("lede")}</p>
          {sections.map(([id, s]) => (
            <Fragment key={id}>
              <h2 id={id}>{s.title}</h2>
              {s.items && <ul>{s.items.map((x) => <li key={x}>{rich(x)}</li>)}</ul>}
              {s.paragraphs?.map((x) => <p key={x}>{rich(x)}</p>)}
            </Fragment>
          ))}
        </article>
      </div>
    </div>
  );
}
