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
import ruleSet from '../../../../vixi/brand/copy-rules.json'

const RULES = ruleSet.groups
  .filter(group => group.scope === 'all' || group.scope === 'renderer' || group.name === 'command-lines')
  .flatMap(group => group.rules.map(([pattern, replacement]) => [new RegExp(pattern, 'g'), replacement] as const))

const KEPT = new Set<string>(ruleSet.kept_literals.values)
const QUICK = /Hermes|Nous|hermes/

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
  search: string
}

/** A parsed catalog entry with its prose branded; its search text also matches the branded words. */
export function rebrandCatalogEntry<T extends CatalogProse>(entry: T): T {
  const branded = {
    name: rebrandRuntimeText(entry.name),
    description: rebrandRuntimeText(entry.description),
    overview: rebrandRuntimeText(entry.overview),
    author: rebrandRuntimeText(entry.author)
  }

  if (Object.entries(branded).every(([key, value]) => entry[key as keyof CatalogProse] === value)) {
    return entry
  }

  const extra = Object.values(branded).join(' ').toLowerCase()

  return { ...entry, ...branded, search: `${entry.search} ${extra}` }
}
