import { getTranslations } from "next-intl/server";
import { ogImage, OG_CONTENT_TYPE, OG_SIZE } from "@/lib/og";

export const size = OG_SIZE;
export const contentType = OG_CONTENT_TYPE;
export const dynamic = "force-static";
export const alt = "Vixi AI: Say it once. Vixi handles the rest.";

export default async function Image() {
  const t = await getTranslations("common");
  return ogImage({ title: t("brand.tagline").replace(". ", ".\n"), subtitle: t("meta.ogSubtitle"), pose: "wave" });
}
