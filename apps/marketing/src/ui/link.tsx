import type { ComponentProps, ReactNode } from "react";

import { localizePath } from "../i18n/locales";
import { useLocale } from "./i18n/provider";

/** An anchor that keeps the visitor in their language on pages that exist in it. */
export function Link({ href, ...rest }: ComponentProps<"a"> & { href: string }) {
  return <a href={localizePath(href, useLocale())} {...rest} />;
}

/** What `<link>` becomes in a `t.rich` message. */
export const richLink = (href: string, className?: string) => (text: ReactNode) => (
  <Link href={href} className={className}>
    {text}
  </Link>
);
