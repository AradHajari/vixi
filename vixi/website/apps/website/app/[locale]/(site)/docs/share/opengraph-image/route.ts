// The docs picture at a fixed address for every docs page's og:image. Next serves docs/opengraph-image.tsx itself at an
// address with a build hash (…/opengraph-image-<hash>), which a page's own metadata cannot name, and a page's own
// openGraph replaces the section's file picture. Same picture, same locales.
import { localeParams } from "@vixi/ui/lib/i18n/config";
import docsImage from "../../opengraph-image";

export const dynamic = "force-static";
export const generateStaticParams = localeParams;

export function GET(_req: Request, ctx: { params: Promise<{ locale: string }> }) {
  return docsImage({ params: ctx.params });
}
