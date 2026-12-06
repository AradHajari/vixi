import type { Metadata } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { JsonLd, breadcrumbLd } from "@/components/site/json-ld";
import { pageMetadata } from "@/lib/metadata";
import { cx } from "@/lib/cx";
import { referenceIndex } from "@/lib/reference-docs";
import type { IconName } from "@/components/marketing/icons";
import { CopyButton } from "./copy-button";
import { Glyph } from "./docs-icons";
import type { NavModel } from "./docs-nav";
import { DOC_GROUPS, DOC_PAGES, docHref, type DocBlock, type DocKey, type DocPageCopy, type DocSubKey } from "./nav";
import { Rich, fill, plain } from "./rich";
import { Toc } from "./toc";

async function docsT() {
  return getTranslations("docs");
}

export async function getPage(key: DocSubKey): Promise<DocPageCopy> {
  return (await docsT()).raw(`pages.${key}`) as DocPageCopy;
}

/** Sidebar label of any page (the overview is "Overview"-like: the index title). */
async function labelOf(key: DocKey) {
  const t = await docsT();
  return key === "overview" ? t("index.navLabel") : t(`pages.${key}.nav`);
}

/** Everything the client sidebar and search need, built on the server from the message file. */
export async function navModel(): Promise<NavModel> {
  const t = await docsT();
  const ui = t.raw("ui") as NavModel["ui"];
  const groups: NavModel["groups"] = await Promise.all(DOC_GROUPS.map(async (g) => ({
    title: t(`groups.${g.key}.title`),
    icon: g.icon,
    pages: await Promise.all(g.pages.map(async (k) => ({ href: docHref(k), label: await labelOf(k) }))),
  })));
  // The reference docs (upstream's docs, rendered by scripts/reference-docs.mjs) follow the guides.
  const reference = referenceIndex();
  for (const s of reference.sections) {
    if (!s.pages.length) continue;
    groups.push({ title: s.title, icon: REFERENCE_ICONS[s.prefix] ?? "file", lazy: true, pages: s.pages.map((p) => ({ href: `/docs/${p.slug}`, label: p.label })) });
  }
  const index: NavModel["index"] = [];
  for (const k of DOC_PAGES) {
    if (k === "overview") {
      index.push({ href: "/docs", title: t("index.title"), where: ui.page, text: `${t("index.title")} ${t("index.lead")}`.toLowerCase() });
      continue;
    }
    const p = t.raw(`pages.${k}`) as DocPageCopy;
    index.push({ href: docHref(k), title: p.title, where: ui.page, text: `${p.title} ${p.description}`.toLowerCase() });
    for (const s of p.sections) {
      const body = s.blocks.map((b) => ("p" in b ? b.p : "ul" in b ? b.ul.join(" ") : "ol" in b ? b.ol.join(" ") : "")).join(" ");
      index.push({ href: `${docHref(k)}#${s.id}`, title: s.title, where: p.title, text: plain(`${p.title} ${s.title} ${body}`).toLowerCase() });
    }
  }
  return { groups, index, ui, moreIndexUrl: "/docs/search-index.json" };
}

/** Sidebar icons of the reference sections (scripts/reference-docs.mjs SECTIONS). */
const REFERENCE_ICONS: Record<string, IconName> = {
  "getting-started": "download", "user-guide/features": "layers", "user-guide/messaging": "chat", "user-guide": "file",
  guides: "map", integrations: "bolt", reference: "hash", "developer-guide": "braces",
};

export async function docMetadata(key: DocSubKey): Promise<Metadata> {
  const p = await getPage(key);
  return pageMetadata({ path: docHref(key), title: p.title, description: p.description });
}

function Block({ block, ui }: { block: DocBlock; ui: { copy: string; copied: string } }) {
  if ("p" in block) return <p><Rich text={block.p} /></p>;
  if ("ul" in block) return <ul>{block.ul.map((x) => <li key={x}><Rich text={x} /></li>)}</ul>;
  if ("ol" in block) return <ol className="docs-steps">{block.ol.map((x) => <li key={x}><Rich text={x} /></li>)}</ol>;
  if ("code" in block) {
    const code = fill(block.code);
    const lang = block.lang ?? "Shell";
    return (
      <div dir="ltr" className="docs-code">
        <div className="flex h-10 items-center justify-between border-b border-white/[.08] pe-1.5 ps-4">
          <span className="font-mono text-[12px] text-white/60">{lang}</span>
          <CopyButton text={code} label={ui.copy} done={ui.copied} className="text-white/75 transition-colors hover:bg-white/10 hover:text-white" />
        </div>
        <pre tabIndex={0} aria-label={lang} className="docs-noscroll overflow-x-auto font-mono"><code>{code}</code></pre>
      </div>
    );
  }
  return (
    <aside className="docs-note">
      <Glyph name="info" className="mt-[3px] size-[18px] text-iris" />
      <div className="min-w-0">
        <p className="!mb-1 font-semibold text-ink">{block.note.title}</p>
        <p className="!mb-0"><Rich text={block.note.text} /></p>
      </div>
    </aside>
  );
}

/** A docs subpage: breadcrumbs, title, lead, sections, "On this page" and previous/next. */
export async function DocPage({ page }: { page: DocSubKey }) {
  const t = await docsT();
  const p = await getPage(page);
  const ui = { copy: t("ui.copy"), copied: t("ui.copied") };
  const group = DOC_GROUPS.find((g) => g.pages.includes(page))!;
  const groupTitle = t(`groups.${group.key}.title`);
  const toc = p.sections.map((s) => [s.id, s.title] as const);
  const i = DOC_PAGES.indexOf(page);
  const prev = DOC_PAGES[i - 1];
  const next = DOC_PAGES[i + 1];
  const card = async (key: DocKey | undefined, label: string, isNext = false) => key && (
    <Link href={docHref(key)} rel={isNext ? "next" : "prev"}
      className={cx("group flex min-h-[76px] flex-col justify-center rounded-[14px] border border-line px-5 py-4 transition-colors hover:border-[var(--faint)] hover:bg-mist", isNext && "items-end text-end sm:col-start-2")}>
      <span className="flex items-center gap-1.5 text-[12.5px] text-muted">
        {!isNext && <Glyph name="arrow" className="size-3.5 rotate-180" />}
        {label}
        {isNext && <Glyph name="arrow" className="size-3.5" />}
      </span>
      <span className="mt-1 text-[15px] font-medium text-ink">{await labelOf(key)}</span>
    </Link>
  );
  return (
    <div className="grid min-w-0 min-[1200px]:grid-cols-[minmax(0,1fr)_200px] min-[1200px]:gap-12">
      <JsonLd data={breadcrumbLd([{ name: t("ui.docs"), path: "/docs" }, { name: p.title, path: docHref(page) }])} />
      <div className="min-w-0 pt-6 lg:pt-10">
        <div className="mx-auto max-w-[740px] min-[1200px]:mx-0">
          <article className="prose-vixi docs-prose">
            <header className="mb-2">
              <nav aria-label={t("ui.breadcrumb")} className="hidden lg:block">
                <ol className="!m-0 flex list-none flex-wrap items-center gap-1.5 !p-0 text-[13px] text-muted">
                  <li className="!m-0"><Link href="/docs" className="docs-crumb">{t("ui.docs")}</Link></li>
                  <li aria-hidden className="!m-0 text-faint"><Glyph name="chevron" className="size-3" /></li>
                  <li className="!m-0"><Link href={docHref(group.pages[0]!)} className="docs-crumb">{groupTitle}</Link></li>
                </ol>
              </nav>
              <h1>{p.title}</h1>
              <p className="docs-lead">{p.lead}</p>
            </header>
            <div className="min-[1200px]:hidden"><Toc items={toc} label={t("ui.onThisPage")} inline /></div>
            {p.sections.map((s) => (
              <section key={s.id} id={s.id} className="scroll-mt-32 lg:scroll-mt-20">
                <h2><a href={`#${s.id}`} className="docs-anchor">{s.title}<Glyph name="link" className="docs-anchor-icon" /></a></h2>
                {s.blocks.map((b, k) => <Block key={k} block={b} ui={ui} />)}
              </section>
            ))}
          </article>
          <nav aria-label={t("ui.prevNext")} className="mt-14 grid gap-3 border-t border-line pt-8 sm:grid-cols-2">
            {await card(prev, t("ui.previous"))}
            {await card(next, t("ui.next"), true)}
          </nav>
        </div>
      </div>
      <aside className="hidden min-[1200px]:block"><Toc items={toc} label={t("ui.onThisPage")} /></aside>
    </div>
  );
}


