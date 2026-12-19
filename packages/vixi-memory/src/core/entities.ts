/**
 * Deterministic entity spotting for memories saved without an explicit `about` list (the CLI,
 * the UI, passive capture, imports). Conservative on purpose: a missed entity only costs a map
 * link, while a false one adds a node the user has to merge or ignore.
 */
export interface SpottedEntity {
  readonly name: string;
  readonly etype: "person" | "place" | "tool" | "topic";
}

const TOOLS = new Set([
  "npm",
  "pnpm",
  "yarn",
  "bun",
  "deno",
  "node",
  "vitest",
  "jest",
  "playwright",
  "git",
  "github",
  "gitlab",
  "docker",
  "kubernetes",
  "postgres",
  "postgresql",
  "mysql",
  "sqlite",
  "redis",
  "react",
  "vue",
  "svelte",
  "typescript",
  "javascript",
  "python",
  "rust",
  "go",
  "vim",
  "neovim",
  "emacs",
  "vscode",
  "cursor",
  "zed",
  "tailwind",
  "vite",
  "webpack",
  "esbuild",
  "terraform",
  "aws",
  "cloudflare",
  "vercel",
  "linear",
  "slack",
  "figma",
]);

// Capitalized words that open sentences or name nothing.
const NOT_NAMES = new Set([
  "i",
  "call",
  "i'm",
  "i've",
  "my",
  "me",
  "we",
  "we're",
  "our",
  "us",
  "you",
  "your",
  "the",
  "a",
  "an",
  "this",
  "that",
  "these",
  "those",
  "it",
  "its",
  "always",
  "never",
  "don't",
  "do",
  "use",
  "prefer",
  "please",
  "when",
  "if",
  "after",
  "before",
  "every",
  "each",
  "all",
  "no",
  "not",
  "and",
  "or",
  "but",
  "also",
  "only",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
]);

const PERSON_AFTER =
  /^\s+(?:is|was)\s+(?:my|our)\s+(?:manager|boss|colleague|coworker|teammate|friend|partner|wife|husband|brother|sister|mother|father|mom|dad|son|daughter|lead|cofounder|co-founder|mentor|report)\b|^\s+(?:maintains|reviews|owns|leads|manages)\b/i;
const PERSON_BEFORE =
  /\b(?:my name is|call me|i am|i'm)\s+$|\b(?:my|our)\s+(?:manager|boss|colleague|coworker|teammate|friend|partner|wife|husband|brother|sister|mother|father|mom|dad|son|daughter|lead|cofounder|co-founder|mentor)\s+(?:is\s+)?$/i;
const PLACE_BEFORE = /\b(?:live|living|lives|based|moved|born|from)\s+(?:in|to)?\s*$/i;

// A run of capitalized words, allowing inner dots and digits (Sigma.js, MacBook Pro, Node 24).
const NAME_RUN = /\b[A-Z][\w.+#-]*[\w+#](?:\s+(?:[A-Z][\w.+#-]*[\w+#]|\d+))*/g;
const TOOL_WORD = /[a-z][\w.:+#-]*/gi;

const clean = (name: string) => name.replace(/[.,;:!?]+$/, "").trim();

export const spotEntities = (text: string): ReadonlyArray<SpottedEntity> => {
  const found = new Map<string, SpottedEntity>();
  const add = (name: string, etype: SpottedEntity["etype"]) => {
    const key = name.toLowerCase();
    const existing = found.get(key);
    if (existing === undefined || (existing.etype === "topic" && etype !== "topic")) {
      found.set(key, { name, etype });
    }
  };
  for (const match of text.matchAll(NAME_RUN)) {
    let words = clean(match[0]).split(/\s+/);
    while (words.length > 0 && NOT_NAMES.has(words[0]!.toLowerCase())) words = words.slice(1);
    if (words.length === 0) continue;
    const name = words.join(" ");
    if (name.length < 2) continue;
    const start = (match.index ?? 0) + match[0].indexOf(words[0]!);
    const before = text.slice(0, start);
    const after = text.slice(start + name.length);
    const lower = name.toLowerCase();
    if (PERSON_AFTER.test(after) || PERSON_BEFORE.test(before)) add(name, "person");
    else if (PLACE_BEFORE.test(before)) add(name, "place");
    else if (TOOLS.has(lower)) add(name, "tool");
    else add(name, "topic");
  }
  const inNames = new Set(
    [...found.values()].flatMap((entity) => entity.name.toLowerCase().split(/\s+/)),
  );
  for (const match of text.matchAll(TOOL_WORD)) {
    const word = clean(match[0]);
    const lower = word.toLowerCase();
    if (TOOLS.has(lower) && !inNames.has(lower)) add(word, "tool");
  }
  return [...found.values()].slice(0, 4);
};

/** Statements about the speaker belong to the person, not to whichever repo they were typed in. */
export const isFirstPerson = (text: string): boolean =>
  /^(?:i|i'm|i've|i'd|my|me)\b/i.test(text.trim()) || /\b(?:my name|call me)\b/i.test(text);

// No `i` flag: it would make \p{Lu} match lowercase letters too.
const NAMED_AS = /\b(?:[Mm]y name is|[Cc]all me)\s+(\p{Lu}[\p{L}'-]*(?:\s+\p{Lu}[\p{L}'-]*)?)/u;
// A bare "I'm X" names the speaker only when X ends the clause: "I'm Sam." but not "I'm Sam's lead".
const SELF_INTRO =
  /(?:^|[.!?]\s+)(?:I am|I['’]m)\s+(\p{Lu}[\p{L}'-]*(?:\s+\p{Lu}[\p{L}'-]*)?)(?=\s*(?:$|[.,;!?]))/u;

/** The name a first-person statement gives the speaker ("My name is Sam", "I'm Sam"), if any. */
export const selfNameIn = (text: string): string | undefined => {
  const match = NAMED_AS.exec(text) ?? SELF_INTRO.exec(text.trim());
  const name = match?.[1]?.trim();
  if (name === undefined || name.length < 2) return undefined;
  const first = name.split(/\s+/)[0]!.toLowerCase();
  return NOT_NAMES.has(first) || TOOLS.has(first) ? undefined : name;
};
