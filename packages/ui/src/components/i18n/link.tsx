"use client";
/**
 * Drop-in for next/link that keeps the visitor in their language: internal absolute hrefs get the locale prefix
 * ("/pricing" → "/fr/pricing"; English stays unprefixed). External URLs, "#hash", /app, /install/… pass through.
 * Pass `locale` to link to a specific language.
 */
import NextLink from "../../platform/router";
import type { ComponentProps } from "react";
import { localizePath, type Locale } from "../../lib/i18n/config";
import { useLocale } from "./provider";

type Props = ComponentProps<typeof NextLink> & { locale?: Locale };

export function Link({ href, locale, ...rest }: Props) {
  const current = useLocale();
  const l = locale ?? current;
  const h = typeof href === "string"
    ? localizePath(href, l)
    : href.pathname ? { ...href, pathname: localizePath(href.pathname, l) } : href;
  return <NextLink href={h} {...rest} />;
}

export default Link;
