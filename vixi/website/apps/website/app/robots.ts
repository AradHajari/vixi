import type { MetadataRoute } from "next";
import { siteUrl } from "@vixi/ui/lib/brand";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [{ userAgent: "*", allow: "/", disallow: ["/app", "/app/", "/auth/", "/capture/"] }],
    sitemap: `${siteUrl()}/sitemap.xml`,
  };
}
