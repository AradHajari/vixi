import type { MetadataRoute } from "next";
import { PAGES } from "@/lib/routes";
import { SITE_URL } from "@/lib/site";

export const dynamic = "force-static";

export default function sitemap(): MetadataRoute.Sitemap {
  return PAGES.map(({ path, priority }) => ({
    url: new URL(path, SITE_URL).toString(),
    changeFrequency: path === "/" || path === "/downloads" ? "weekly" : "monthly",
    priority,
  }));
}
