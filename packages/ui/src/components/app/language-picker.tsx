"use client";
/** Settings → Language: the app's display language, as one settings row. Applies at once (lang/dir/script switch with the new dictionary). */
import { LOCALES, LOCALE_INFO, type Locale } from "../../lib/i18n/config";
import { useLocale, useSetLocale, useT } from "../i18n/provider";
import { Row } from "./pages-ui";

export function LanguagePicker({ id = "app-language" }: { id?: string }) {
  const t = useT("app.common.language");
  const locale = useLocale();
  const setLocale = useSetLocale();
  if (!setLocale) return null;
  return (
    <Row title={t("label")} detail={t("hint")} htmlFor={id} wrap testid="language-picker">
      <select id={id} className="select input-sm st-select" value={locale} onChange={(e) => setLocale(e.target.value as Locale)} data-testid="language-select">
        {LOCALES.map((l) => <option key={l} value={l} lang={l} dir={LOCALE_INFO[l].dir}>{LOCALE_INFO[l].native}</option>)}
      </select>
    </Row>
  );
}
