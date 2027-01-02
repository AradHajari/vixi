import { GITHUB_REPOSITORY_URL } from "./site";

export const SITE_ORIGIN = "https://tavix.dev";
export const SITE_NAME = "Vixi AI";
export const SITE_TAGLINE = "One app for all your AI agents";

export type JsonLd = Record<string, unknown>;

const ORGANIZATION_ID = `${SITE_ORIGIN}/#organization`;
const WEBSITE_ID = `${SITE_ORIGIN}/#website`;
const SOFTWARE_ID = `${SITE_ORIGIN}/#software`;

export const absoluteUrl = (pathname: string): string => new URL(pathname, SITE_ORIGIN).href;

export const organizationJsonLd = (): JsonLd => ({
  "@type": "Organization",
  "@id": ORGANIZATION_ID,
  name: "Vixi AI",
  url: SITE_ORIGIN,
  logo: absoluteUrl("/apple-touch-icon.png"),
  sameAs: ["https://github.com/AradHajari"],
});

export const websiteJsonLd = (): JsonLd => ({
  "@type": "WebSite",
  "@id": WEBSITE_ID,
  name: SITE_NAME,
  url: SITE_ORIGIN,
  publisher: { "@id": ORGANIZATION_ID },
});

export const softwareJsonLd = (description: string): JsonLd => ({
  "@type": "SoftwareApplication",
  "@id": SOFTWARE_ID,
  name: SITE_NAME,
  description,
  url: SITE_ORIGIN,
  downloadUrl: absoluteUrl("/download"),
  applicationCategory: "DeveloperApplication",
  operatingSystem: "macOS, Windows, Linux, Android",
  license: "https://opensource.org/license/mit",
  isAccessibleForFree: true,
  offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
  publisher: { "@id": ORGANIZATION_ID },
  sameAs: [GITHUB_REPOSITORY_URL],
});

/** The open-source tools that also work without Vixi. */
export const toolJsonLd = (tool: {
  name: string;
  description: string;
  path: string;
  repository: string;
  license: string;
  category?: string;
}): JsonLd => ({
  "@type": "SoftwareApplication",
  name: tool.name,
  description: tool.description,
  url: absoluteUrl(tool.path),
  downloadUrl: tool.repository,
  applicationCategory: tool.category ?? "DeveloperApplication",
  operatingSystem: "macOS, Windows, Linux",
  license: tool.license,
  isAccessibleForFree: true,
  offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
});

export const breadcrumbJsonLd = (items: ReadonlyArray<{ name: string; path: string }>): JsonLd => ({
  "@type": "BreadcrumbList",
  itemListElement: items.map((item, index) => ({
    "@type": "ListItem",
    position: index + 1,
    name: item.name,
    item: absoluteUrl(item.path),
  })),
});

/** Answers may hold `<link>` markup for the page, which plain-text structured data leaves out. */
export const faqJsonLd = (faqs: ReadonlyArray<{ q: string; a: string }>): JsonLd => ({
  "@type": "FAQPage",
  mainEntity: faqs.map(({ q, a }) => ({
    "@type": "Question",
    name: q,
    acceptedAnswer: { "@type": "Answer", text: a.replace(/ ?<link>.*?<\/link>/g, "") },
  })),
});

export const jsonLdGraph = (nodes: ReadonlyArray<JsonLd>): string =>
  // `<` is escaped so page text inside the graph can never close the script tag.
  JSON.stringify({ "@context": "https://schema.org", "@graph": nodes }).replace(/</g, "\\u003c");

export const STATIC_PAGES = [
  { path: "/", priority: "1.0" },
  { path: "/download", priority: "0.9" },
  { path: "/pricing", priority: "0.8" },
  { path: "/integrations", priority: "0.8" },
  { path: "/security", priority: "0.7" },
  { path: "/use-cases", priority: "0.7" },
  { path: "/use-cases/coding", priority: "0.7" },
  { path: "/use-cases/pull-requests", priority: "0.7" },
  { path: "/use-cases/devices", priority: "0.7" },
  { path: "/chrome", priority: "0.8" },
  { path: "/computer", priority: "0.8" },
  { path: "/memory", priority: "0.8" },
  { path: "/about", priority: "0.6" },
  { path: "/support", priority: "0.5" },
  { path: "/brand", priority: "0.4" },
  { path: "/legal", priority: "0.3" },
  { path: "/privacy-policy", priority: "0.3" },
  { path: "/security-policy", priority: "0.3" },
  { path: "/terms-of-service", priority: "0.3" },
] as const;
