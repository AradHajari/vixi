import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type { GraphEntity, GraphSnapshot } from "../core/graph.ts";

export const MIRROR_MANIFEST = ".memory-mirror.json";

/** What a mirror needs from the store; `MemoryStore` satisfies this. */
export interface VaultSource {
  readonly graph: () => GraphSnapshot;
}

const sanitize = (name: string): string =>
  name
    .replace(/[\p{C}/\\:*?"<>|#^[\]]+/gu, "-")
    .replace(/\s+/g, " ")
    .replace(/^[\s.-]+|[\s.]+$/g, "")
    .slice(0, 120);

const readManifest = (vaultDir: string): ReadonlySet<string> => {
  try {
    const parsed: unknown = JSON.parse(
      NodeFS.readFileSync(NodePath.join(vaultDir, MIRROR_MANIFEST), "utf8"),
    );
    const files =
      typeof parsed === "object" && parsed !== null && "files" in parsed ? parsed.files : [];
    return new Set(
      Array.isArray(files)
        ? files.filter(
            (file): file is string => typeof file === "string" && file === NodePath.basename(file),
          )
        : [],
    );
  } catch {
    return new Set();
  }
};

/** Writes only when content changed, via a temp file and rename. Returns whether it wrote. */
const writeAtomic = (path: string, content: string): boolean => {
  try {
    if (NodeFS.readFileSync(path, "utf8") === content) return false;
  } catch {}
  const temp = NodePath.join(
    NodePath.dirname(path),
    `.${NodePath.basename(path)}.${process.pid}.tmp`,
  );
  NodeFS.writeFileSync(temp, content);
  NodeFS.renameSync(temp, path);
  return true;
};

const yamlString = (value: string) => JSON.stringify(value);

const push = <K, V>(map: Map<K, Array<V>>, key: K, value: V) => {
  const list = map.get(key);
  if (list === undefined) map.set(key, [value]);
  else list.push(value);
};

/**
 * One-way Obsidian mirror: a note per entity listing its active memories, with `[[wikilinks]]`
 * to the other entities they mention and a Related section from REL/ASSOC links, plus
 * `index.md`. Only files recorded in `.memory-mirror.json` are ever overwritten or removed; a
 * name already taken by someone else's file gets a ` (memory)` suffix instead.
 */
export const mirrorVault = (
  store: VaultSource,
  vaultDir: string,
): { readonly written: number; readonly removed: number } => {
  NodeFS.mkdirSync(vaultDir, { recursive: true });
  const owned = readManifest(vaultDir);
  const graph = store.graph();
  const taken = new Set<string>();
  const claim = (base: string): string => {
    for (let attempt = 1; ; attempt += 1) {
      const file = `${base}${attempt === 1 ? "" : attempt === 2 ? " (memory)" : ` (memory ${attempt - 1})`}.md`;
      const free =
        !taken.has(file.toLowerCase()) &&
        (owned.has(file) || !NodeFS.existsSync(NodePath.join(vaultDir, file)));
      if (free) {
        taken.add(file.toLowerCase());
        return file;
      }
    }
  };

  const indexFile = claim("index");
  const fileOf = new Map<string, string>();
  const entities = [...graph.entities].sort(
    (a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1),
  );
  for (const entity of entities) fileOf.set(entity.id, claim(sanitize(entity.name) || entity.id));
  const byId = new Map(entities.map((entity) => [entity.id, entity]));
  const link = (entity: GraphEntity) => {
    const target = fileOf.get(entity.id)!.slice(0, -3);
    const label = entity.name.replace(/[[\]|\n]/g, " ");
    return target === label ? `[[${target}]]` : `[[${target}|${label}]]`;
  };

  const memoriesOf = new Map<string, Array<string>>();
  for (const memory of graph.memories) {
    if (memory.state !== "active") continue;
    for (const entityId of memory.entityIds) {
      if (!byId.has(entityId)) continue;
      const others = memory.entityIds
        .filter((other) => other !== entityId && byId.has(other))
        .map((other) => link(byId.get(other)!));
      const line = [memory.text.replace(/\s+/g, " ").trim(), ...others].join(" ");
      push(memoriesOf, entityId, line);
    }
  }
  const relatedOf = new Map<string, Array<string>>();
  for (const edge of graph.links) {
    if (edge.type !== "REL" && edge.type !== "ASSOC") continue;
    const from = byId.get(edge.from);
    const to = byId.get(edge.to);
    if (from === undefined || to === undefined || from.id === to.id) continue;
    const label = edge.type === "REL" ? (edge.predicate ?? "related to") : "associated";
    push(relatedOf, from.id, `${label} ${link(to)}`);
    push(relatedOf, to.id, `${label} ${link(from)}`);
  }

  let written = 0;
  const files = new Set<string>([indexFile]);
  for (const entity of entities) {
    const file = fileOf.get(entity.id)!;
    files.add(file);
    const memories = memoriesOf.get(entity.id) ?? [];
    const related = [...new Set(relatedOf.get(entity.id) ?? [])];
    const lines = [
      "---",
      `id: ${yamlString(entity.id)}`,
      `type: ${yamlString(entity.etype)}`,
      `domain: ${entity.domainId === null ? "null" : yamlString(entity.domainId)}`,
      "---",
      "",
      `# ${entity.name}`,
      "",
      ...(memories.length > 0
        ? ["## Memories", "", ...memories.map((line) => `- ${line}`), ""]
        : []),
      ...(related.length > 0 ? ["## Related", "", ...related.map((line) => `- ${line}`), ""] : []),
    ];
    if (writeAtomic(NodePath.join(vaultDir, file), lines.join("\n"))) written += 1;
  }
  const domainName = new Map(graph.domains.map((domain) => [domain.id, domain.name]));
  const groups = new Map<string, Array<GraphEntity>>();
  for (const entity of entities) {
    const name =
      (entity.domainId === null ? undefined : domainName.get(entity.domainId)) ?? "Other";
    push(groups, name, entity);
  }
  const index = [
    "# Memory",
    "",
    ...[...groups].flatMap(([name, members]) => [
      `## ${name}`,
      "",
      ...members.map((entity) => `- ${link(entity)} (${memoriesOf.get(entity.id)?.length ?? 0})`),
      "",
    ]),
  ];
  if (writeAtomic(NodePath.join(vaultDir, indexFile), index.join("\n"))) written += 1;

  let removed = 0;
  for (const file of owned) {
    if (files.has(file)) continue;
    try {
      NodeFS.unlinkSync(NodePath.join(vaultDir, file));
      removed += 1;
    } catch {}
  }
  writeAtomic(
    NodePath.join(vaultDir, MIRROR_MANIFEST),
    `${JSON.stringify({ files: [...files].sort() }, null, 2)}\n`,
  );
  return { written, removed };
};
