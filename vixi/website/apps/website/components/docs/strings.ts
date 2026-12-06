import type { Translator } from "@vixi/ui/lib/i18n/format";

/**
 * English text for the open-source links, used until a locale's catalog has the key. The docs pages themselves are
 * English only; these few strings sit on translated pages, so they belong in messages/<locale>.json.
 */
export const EN = {
  "nav.docs.label": "Docs",
  "nav.docs.overview": "All docs",
  "nav.docs.group": "Open source",
  "nav.docs.learnGroup": "Learn Vixi",
  "nav.docs.quickstart": "Quickstart",
  "nav.docs.quickstartLine": "Set up Vixi and give it a first task.",
  "nav.docs.capabilities": "What Vixi can do",
  "nav.docs.capabilitiesLine": "Every capability, with examples and limits.",
  "nav.docs.howItWorks": "How it works",
  "nav.docs.howItWorksLine": "The parts of Vixi and how they fit together.",
  "nav.docs.homeLine": "How Vixi works and how to set it up.",
  "nav.docs.selfHost": "Self-host",
  "nav.docs.selfHostLine": "Run Vixi on your own server.",
  "nav.docs.benchmarks": "Benchmarks",
  "nav.docs.benchmarksLine": "All results, including ties and losses.",
  "nav.docs.github": "GitHub",
  "nav.docs.githubLine": "Read the source code.",
  "landing.openSource.title": "Open source. Host it yourself.",
  "landing.openSource.lead": "Run Vixi on your own server with Docker and your own model key. One command sets up the whole stack.",
  "landing.openSource.command": "Install with one command",
  "landing.openSource.licence": "Vixi is open source under the MIT license, based on Hermes Agent by Nous Research.",
  "landing.openSource.github": "View on GitHub",
  "landing.openSource.images": "Container images",
  "docs.englishOnly": "This guide is available in English only.",
} as const;

export type OssKey = keyof typeof EN;

/** `t` must be a root translator. */
export const oss = (t: Translator, key: OssKey): string => (t.has(key) ? t(key) : EN[key]);
