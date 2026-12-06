import "server-only";
import type { Locale } from "@vixi/ui/lib/i18n/config";
import { createTranslator, type Translator } from "@vixi/ui/lib/i18n/format";
import { getMessages } from "./messages";

/**
 * A translator for an explicit locale. Safe everywhere on the server, including image routes
 * (opengraph-image.tsx) and route handlers, which can't read root params.
 */
export async function getTranslator(locale: Locale, namespace = ""): Promise<Translator> {
  return createTranslator(locale, await getMessages(locale), namespace);
}
