import type { Metadata } from "next";
import Link from "@vixi/ui/components/i18n/link";
import { Arrow, Box, Diagram } from "@/components/docs/diagram";
import { SearchTrigger } from "@/components/docs/docs-nav";
import { Icon, type IconName } from "@/components/docs/icons";
import { DOCS, DOC_GROUPS, navLabel, type DocKey } from "@/components/docs/nav";
import { DOCS_IMAGE, EnglishOnly, Sec } from "@/components/docs/ui";
import { localizePath } from "@vixi/ui/lib/i18n/config";
import { pageMetadata } from "@/lib/i18n/metadata";
import { paramLocale } from "@/lib/i18n/params";
import { getLocale, getT } from "@/lib/i18n/server";
import { getTranslator } from "@/lib/i18n/translate";

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const locale = await paramLocale(params);
  const t = await getTranslator(locale, "docs.meta");
  return pageMetadata({ locale, path: "/docs", title: t("title"), description: t("description"), image: DOCS_IMAGE(locale) });
}

const P = "home" as const;

const PATHS: Array<{ title: string; line: string; icon: IconName; pages: DocKey[] }> = [
  { title: "New to Vixi", icon: "start", line: "What it is, how to start, and the words it uses.", pages: ["whatIsVixi", "quickstart", "concepts"] },
  { title: "Using Vixi", icon: "chat", line: "Everything it can do, and how to stay in control.", pages: ["chat", "integrations", "connections"] },
  { title: "Running Vixi", icon: "server", line: "Host it yourself, configure it, and build on it.", pages: ["selfHosting", "configuration", "api"] },
];

const POPULAR: DocKey[] = ["quickstart", "chat", "integrations", "connections", "memory", "automations", "selfHosting", "faq"];

const tile = "grid size-9 shrink-0 place-items-center rounded-[10px] border border-line bg-mist text-ink";

export default async function Docs() {
  const t = (await getT()).sub("docs");
  const locale = await getLocale();
  const to = (path: string) => localizePath(path, locale);
  return (
    <div className="mx-auto max-w-[1080px] pb-4 pt-8 lg:pt-14">
      <header className="max-w-[680px]">
        <h1 className="font-display text-[clamp(32px,2.2vw+18px,46px)] font-semibold leading-[1.08] tracking-[-0.03em] text-ink [text-wrap:balance]">{t("title")}</h1>
        <p className="mt-4 text-[clamp(17px,0.4vw+15px,19px)] leading-[1.55] text-muted [text-wrap:pretty]">{t("lead")}</p>
        <SearchTrigger className="mt-7 max-w-[520px]" />
      </header>
      <div className="mt-6"><EnglishOnly /></div>

      <div lang="en" dir="ltr" className="prose-tavix docs-prose docs-home">
        <Sec page={P} id="paths">
          <ul className="grid gap-3 md:grid-cols-3">
            {PATHS.map((path) => (
              <li key={path.title} className="flex flex-col rounded-[16px] border border-line bg-paper p-5">
                <span className={tile}><Icon name={path.icon} /></span>
                <p className="!mb-1 !mt-4 text-[16px] font-semibold text-ink">{path.title}</p>
                <p className="!mb-3 text-[14.5px] leading-snug text-muted">{path.line}</p>
                <ul className="!mb-0 mt-auto space-y-0.5 border-t border-line pt-3">
                  {path.pages.map((k) => (
                    <li key={k}><Link href={DOCS[k].href} className="docs-row">{navLabel(k)}<Icon name="arrow" className="size-3.5" /></Link></li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        </Sec>

        <Sec page={P} id="all-docs">
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {DOC_GROUPS.map((g) => (
              <li key={g.title} className="flex flex-col rounded-[16px] border border-line bg-paper p-5">
                <div className="flex items-center gap-3">
                  <span className={tile}><Icon name={g.icon} /></span>
                  <p className="!m-0 text-[15.5px] font-semibold leading-tight text-ink">{g.title}</p>
                </div>
                <p className="!mb-3 !mt-3 text-[14px] leading-snug text-muted">{g.line}</p>
                <ul className={`!mb-0 grid gap-x-4 border-t border-line pt-3 ${g.pages.length > 6 ? "grid-cols-2" : ""}`}>
                  {g.pages.filter((k) => k !== P).map((k) => (
                    <li key={k} className="min-w-0"><Link href={DOCS[k].href} className="docs-link">{navLabel(k)}</Link></li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        </Sec>

        <Sec page={P} id="popular">
          <ul className="grid gap-x-8 sm:grid-cols-2">
            {POPULAR.map((k) => (
              <li key={k} className="border-b border-line">
                <Link href={DOCS[k].href} className="docs-popular group">
                  <span className="min-w-0 flex-1">
                    <span className="block text-[15px] font-medium text-ink">{DOCS[k].title}</span>
                    <span className="mt-0.5 block truncate text-[13.5px] text-muted">{DOCS[k].lead}</span>
                  </span>
                  <Icon name="arrow" className="size-4 text-faint transition-transform group-hover:translate-x-0.5 group-hover:text-ink" />
                </Link>
              </li>
            ))}
          </ul>
        </Sec>

        <Sec page={P} id="in-brief">
          <div className="max-w-[720px]">
            <p><strong>Vixi is a personal AI agent.</strong> You ask in a chat, and it does the work: it researches, uses websites, writes documents, works in the apps and chats you connect, uses your computer and a real browser when you allow it, and runs tasks on a schedule. Each person has their own Vixi. It runs in Vixi Cloud, on your own computer or on a server you run, and the desktop, phone and web apps are windows onto it.</p>
            <p>It asks before risky steps, it asks you before every saved card it fills in, and it keeps saved passwords in an encrypted vault the model never sees. <Link href="/docs/what-is-vixi">Read the full introduction</Link>. Select a part of the map to read how it works.</p>
            <p>Vixi is based on <a href="https://github.com/NousResearch/hermes-agent">Hermes Agent</a> by Nous Research (MIT). Its source is on <a href="https://github.com/AradHajari/vixi">GitHub</a>.</p>
          </div>
          <Diagram id="map-svg" title="Vixi system map" h={300} interactive
            desc="Your apps connect to your Vixi, which runs in Vixi Cloud, on your computer or on your own server. Your Vixi uses helpers, memory, context and connected accounts. Each part links to its guide.">
            <Box x={20} y={20} w={180} h={84} t="Your apps" s={["Desktop, phone,", "web"]} href={to("/docs/multi-device")} />
            <Arrow both d="M204 62H246" />
            <Box x={250} y={20} w={180} h={84} t="Where it runs" s={["Cloud, your computer", "or your server"]} tone="k" href={to("/docs/architecture")} />
            <Arrow both d="M434 62H476" />
            <Box x={480} y={20} w={180} h={84} t="Your Vixi" s={["Agent and files"]} tone="m" href={to("/docs/architecture#workspace")} />
            <Arrow d="M570 106V152H88V193" /><path className="a" d="M570 152H592" /><Arrow d="M256 152V193" /><Arrow d="M424 152V193" /><Arrow d="M592 152V193" />
            <Box x={14} y={196} w={148} h={84} t="Helpers" s={["Split large tasks"]} href={to("/docs/delegation")} />
            <Box x={182} y={196} w={148} h={84} t="Memory" s={["Saved facts"]} href={to("/docs/memory")} />
            <Box x={350} y={196} w={148} h={84} t="Context" s={["Long chats"]} href={to("/docs/compaction")} />
            <Box x={518} y={196} w={148} h={84} t="Connections" s={["Apps, approvals"]} href={to("/docs/connections")} />
          </Diagram>
        </Sec>
      </div>
    </div>
  );
}
