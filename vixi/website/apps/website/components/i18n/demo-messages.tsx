import type { ReactNode } from "react";
import { I18nExtend } from "@vixi/ui/components/i18n/provider";
import { demoMessages } from "@/lib/i18n/client-messages";
import { getLocale, getMessages } from "@/lib/i18n/server";

/** Ships the demo scripts (demos.*, edu.*) to the browser for this subtree. Wrap pages that play demos in it. */
export async function DemoMessages({ children }: { children: ReactNode }) {
  return <I18nExtend messages={demoMessages(await getMessages(await getLocale()))}>{children}</I18nExtend>;
}
