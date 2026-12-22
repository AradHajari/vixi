import type { Locale } from "./locales";
import demosDe from "./messages/demos/de.json";
import demosEn from "./messages/demos/en.json";
import demosEs from "./messages/demos/es.json";
import demosFr from "./messages/demos/fr.json";
import demosJa from "./messages/demos/ja.json";
import demosKo from "./messages/demos/ko.json";
import demosPl from "./messages/demos/pl.json";
import demosPtBR from "./messages/demos/pt-BR.json";
import demosRu from "./messages/demos/ru.json";
import demosSv from "./messages/demos/sv.json";
import demosZhHans from "./messages/demos/zh-Hans.json";
import de from "./messages/de.json";
import en from "./messages/en.json";
import es from "./messages/es.json";
import fr from "./messages/fr.json";
import ja from "./messages/ja.json";
import ko from "./messages/ko.json";
import pl from "./messages/pl.json";
import ptBR from "./messages/pt-BR.json";
import ru from "./messages/ru.json";
import sv from "./messages/sv.json";
import zhHans from "./messages/zh-Hans.json";
import pagesDe from "./messages/pages/de.json";
import pagesEn from "./messages/pages/en.json";
import pagesEs from "./messages/pages/es.json";
import pagesFr from "./messages/pages/fr.json";
import pagesJa from "./messages/pages/ja.json";
import pagesKo from "./messages/pages/ko.json";
import pagesPl from "./messages/pages/pl.json";
import pagesPtBR from "./messages/pages/pt-BR.json";
import pagesRu from "./messages/pages/ru.json";
import pagesSv from "./messages/pages/sv.json";
import pagesZhHans from "./messages/pages/zh-Hans.json";

const english = { ...en, demos: demosEn, pages: pagesEn };

export type Messages = typeof english;
export type MessageNamespace = keyof Messages;

const MESSAGES: Record<Locale, Messages> = {
  en: english,
  de: { ...de, demos: demosDe, pages: pagesDe },
  es: { ...es, demos: demosEs, pages: pagesEs },
  fr: { ...fr, demos: demosFr, pages: pagesFr },
  ja: { ...ja, demos: demosJa, pages: pagesJa },
  ko: { ...ko, demos: demosKo, pages: pagesKo },
  pl: { ...pl, demos: demosPl, pages: pagesPl },
  "pt-BR": { ...ptBR, demos: demosPtBR, pages: pagesPtBR },
  ru: { ...ru, demos: demosRu, pages: pagesRu },
  sv: { ...sv, demos: demosSv, pages: pagesSv },
  "zh-Hans": { ...zhHans, demos: demosZhHans, pages: pagesZhHans },
};

export const messagesFor = (locale: Locale): Messages => MESSAGES[locale];
