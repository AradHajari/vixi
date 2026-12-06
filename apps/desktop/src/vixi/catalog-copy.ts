// The brand rules for text the app downloads while it runs: the plugin and skill galleries (Capabilities
// → Plugins / Skills) read published catalog snapshots, which the build-time transform never sees, so
// their "Hermes" prose would otherwise reach the screen. Same rule set as the build
// (vixi/brand/copy-rules.json, groups scoped 'all' and 'renderer', in file order), plus 'command-lines':
// the build skips it because a source literal starting 'hermes …' may be a command the app runs, but a
// catalog description is prose, and its 'hermes fish speak' is an example for the user (the vixi CLI).
//
// Only the prose people read is branded: name, description, overview and the author line ("Hermes Agent +
// Teknium" is the product's own skills). Ids, install identifiers, repos and links stay verbatim, so
// installs and updates keep resolving against the catalog.
//
// The product's own entries (copy-rules.json `catalog_official`: official or bundled plugins, built-in or
// optional skills, the upstream maintainer) are branded whole. A third-party entry keeps its name and author
// as published, and its prose keeps the proper names those give it ("The Hermes Gazette" under a "Hermes
// Gazette" card) while generic product references still become Vixi. The dashboard API applies the same rule
// (vixi/backend/dashboard_copy.py); both are checked against copy-cases.json `catalog`.
import ruleSet from '../../../../vixi/brand/copy-rules.json'

const RULES = ruleSet.groups
  .filter(group => group.scope === 'all' || group.scope === 'renderer' || group.name === 'command-lines')
  .flatMap(group => group.rules.map(([pattern, replacement]) => [new RegExp(pattern, 'g'), replacement] as const))

const KEPT = new Set<string>(ruleSet.kept_literals.values)
const QUICK = /Hermes|Nous|hermes/
const BRAND_WORD = /Hermes|Nous/
const OFFICIAL_SOURCES = new Set<string>(ruleSet.catalog_official.sources)
const OFFICIAL_MAINTAINERS = new Set<string>(ruleSet.catalog_official.maintainers)

/** Brand one piece of downloaded prose; a whole kept literal ("Nous Portal") stays. */
export function rebrandRuntimeText(text: string): string {
  if (!text || !QUICK.test(text) || KEPT.has(text)) {
    return text
  }

  return RULES.reduce((out, [pattern, replacement]) => out.replace(pattern, replacement), text)
}

interface CatalogProse {
  name: string
  description: string
  overview: string
  author: string
  source: string
  search: string
}

/** Whether an entry is part of the product's own ecosystem (copy-rules.json `catalog_official`). */
export const isOfficialEntry = ({ author, source }: Pick<CatalogProse, 'author' | 'source'>) =>
  OFFICIAL_SOURCES.has(source) || OFFICIAL_MAINTAINERS.has(author)

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Brand `text` except for each of `names`, kept exactly as written. */
function rebrandKeeping(text: string, names: string[]): string {
  const present = names.filter(name => text.includes(name))

  if (!present.length) {
    return rebrandRuntimeText(text)
  }

  const parts = text.split(new RegExp(`(${present.map(escapeRegExp).join('|')})`))

  return parts.map((part, i) => (i % 2 ? part : rebrandRuntimeText(part))).join('')
}

/** A parsed catalog entry with its prose branded; its search text also matches the branded words. */
export function rebrandCatalogEntry<T extends CatalogProse>(entry: T): T {
  const official = isOfficialEntry(entry)

  const names = official
    ? []
    : [...new Set([entry.name, entry.author].map(name => name.trim()))]
        .filter(name => BRAND_WORD.test(name))
        .sort((a, b) => b.length - a.length)

  const branded = {
    name: official ? rebrandRuntimeText(entry.name) : entry.name,
    description: rebrandKeeping(entry.description, names),
    overview: rebrandKeeping(entry.overview, names),
    author: official ? rebrandRuntimeText(entry.author) : entry.author
  }

  if (Object.entries(branded).every(([key, value]) => entry[key as keyof CatalogProse] === value)) {
    return entry
  }

  const extra = Object.values(branded).join(' ').toLowerCase()

  return { ...entry, ...branded, search: `${entry.search} ${extra}` }
}
