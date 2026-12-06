import { redirect } from "next/navigation";
import { localizePath } from "@vixi/ui/lib/i18n/config";
import { getLocale } from "@/lib/i18n/server";

/** /help → /docs (and /fr/help → /fr/docs). */
export default async function Help() {
  redirect(localizePath("/docs", await getLocale()));
}
