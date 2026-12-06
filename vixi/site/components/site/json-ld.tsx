import { REPO_URL, SITE_URL } from "@/lib/site";

type Ld = Record<string, unknown>;

/** Structured data for search engines. `<` is escaped so the JSON can never close the script tag. */
export function JsonLd({ data }: { data: Ld | Ld[] }) {
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(data).replace(/</g, "\\u003c") }} />;
}

export const organizationLd = (): Ld => ({
  "@context": "https://schema.org",
  "@type": "Organization",
  name: "Vixi AI",
  url: SITE_URL,
  logo: `${SITE_URL}/icon-512.png`,
  sameAs: [REPO_URL],
});

export const websiteLd = (description: string): Ld => ({
  "@context": "https://schema.org",
  "@type": "WebSite",
  name: "Vixi AI",
  url: SITE_URL,
  description,
  inLanguage: "en",
});

export const softwareLd = (description: string): Ld => ({
  "@context": "https://schema.org",
  "@type": "SoftwareApplication",
  name: "Vixi",
  applicationCategory: "ProductivityApplication",
  operatingSystem: "macOS, Windows, Linux, iOS, Android, Web",
  description,
  url: SITE_URL,
  offers: { "@type": "Offer", price: "0", priceCurrency: "CAD" },
  publisher: { "@type": "Organization", name: "Vixi AI" },
});

export const breadcrumbLd = (items: Array<{ name: string; path: string }>): Ld => ({
  "@context": "https://schema.org",
  "@type": "BreadcrumbList",
  itemListElement: items.map((it, i) => ({ "@type": "ListItem", position: i + 1, name: it.name, item: new URL(it.path, SITE_URL).toString() })),
});
