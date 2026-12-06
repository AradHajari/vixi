/**
 * Structured data (schema.org JSON-LD). Server Components only; each helper returns a plain object for <JsonLd>.
 * Home: Organization + WebSite + SoftwareApplication. Pages with an FAQ: FAQPage (components/pages/faq.tsx and
 * the home FAQ). Deep pages (use cases, /for/*): BreadcrumbList.
 */
import { siteUrl } from "@vixi/ui/lib/brand";
import { localizePath, type Locale } from "@vixi/ui/lib/i18n/config";

type Ld = Record<string, unknown>;

/** `<` is escaped so the JSON can never close the script tag. */
export function JsonLd({ data }: { data: Ld | Ld[] }) {
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(data).replace(/</g, "\\u003c") }} />;
}

const abs = (path: string, locale: Locale) => {
  const p = localizePath(path, locale);
  return `${siteUrl()}${p === "/" ? "" : p}`;
};
const ORG_ID = () => `${siteUrl()}/#organization`;

export function organizationLd(): Ld {
  return {
    "@context": "https://schema.org",
    "@type": "Organization",
    "@id": ORG_ID(),
    name: "Vixi AI",
    url: siteUrl(),
    logo: `${siteUrl()}/brand/tavix-app-icon.svg`,
  };
}

export function websiteLd(locale: Locale, description: string): Ld {
  return {
    "@context": "https://schema.org",
    "@type": "WebSite",
    "@id": `${siteUrl()}/#website`,
    name: "Vixi AI",
    url: abs("/", locale),
    inLanguage: locale,
    description,
    publisher: { "@id": ORG_ID() },
  };
}

export function softwareApplicationLd(locale: Locale, description: string): Ld {
  return {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: "Vixi",
    alternateName: "Vixi AI",
    applicationCategory: "ProductivityApplication",
    operatingSystem: "Web, Android",
    url: abs("/", locale),
    inLanguage: locale,
    description,
    image: `${siteUrl()}/brand/tavix-app-icon.svg`,
    offers: { "@type": "Offer", price: "0", priceCurrency: "CAD" },
    publisher: { "@id": ORG_ID() },
  };
}

/** Plain text for structured data: rich-text tags (<link>, <b>, <code>) dropped, whitespace collapsed. */
export const plainText = (s: string) => s.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();

export function faqLd(items: ReadonlyArray<{ q: string; a: string }>): Ld {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: items.map((it) => ({
      "@type": "Question",
      name: plainText(it.q),
      acceptedAnswer: { "@type": "Answer", text: plainText(it.a) },
    })),
  };
}

/** `crumbs`: [name, unprefixed path] from the home page down to this page. */
export function breadcrumbLd(locale: Locale, crumbs: ReadonlyArray<readonly [string, string]>): Ld {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: crumbs.map(([name, path], i) => ({ "@type": "ListItem", position: i + 1, name, item: abs(path, locale) })),
  };
}
