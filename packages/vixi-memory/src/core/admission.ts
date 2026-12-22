import type { MemoryKind } from "./ops.ts";
import type { MemoryOrigin } from "./store.ts";
import { tokenize, trigrams } from "./views.ts";

/** Why a statement is not worth keeping for years. */
export const ADMISSION_REASONS = [
  "transient_task",
  "code_trivia",
  "repo_docs",
  "uninformative",
] as const;
export type AdmissionReason = (typeof ADMISSION_REASONS)[number];

export interface AdmissionInput {
  readonly statement: string;
  readonly origin: MemoryOrigin;
  readonly kind?: MemoryKind | undefined;
  readonly slot?: string | undefined;
  /** The user asked for this to be remembered, so only the secret check still applies. */
  readonly explicit?: boolean | undefined;
  /** Passages of the repo's own instructions and README. The caller reads and caches the files. */
  readonly repoDocs?: ReadonlyArray<string> | undefined;
}

export type AdmissionResult =
  | { readonly status: "ok" }
  | { readonly status: "rejected"; readonly reason: AdmissionReason }
  /** Plausible but unproven: goes to the Checkup inbox instead of active memory. */
  | { readonly status: "review"; readonly reason: AdmissionReason };

const MIN_CONTENT_TOKENS = 3;
const REPO_DOCS_CONTAINMENT = 0.8;

const TRANSIENT: ReadonlyArray<RegExp> = [
  /\b(?:currently|in progress|next steps?|right now|at the moment|wip)\b/i,
  /\b(?:(?:PR|MR|pull request|merge request|issue|ticket)\s*#?\d+|(?:PR|MR|pull request|merge request|issue|ticket)s\s*#\d+)\b/i,
  // Not a six-digit hex color, and not "our #1 priority".
  /(?:^|\s)#\d{2,5}\b/,
  /\b(?:feat|feature|fix|bugfix|hotfix|chore|refactor|wip)\/[a-z0-9][\w./-]*/i,
];
const HEX_WORD = /(?<![#\w-])[0-9a-f]{7,40}(?![\w-])/g;

/** Hex words with both digits and letters: neither a plain number nor an English word. */
const hasGitSha = (text: string) =>
  (text.match(HEX_WORD) ?? []).some((word) => /\d/.test(word) && /[a-f]/.test(word));

/** Often a passing remark, sometimes a real change of habit: only the user can tell. */
const TIME_BOUND =
  /\b(?:today|tomorrow|tonight|yesterday|this (?:morning|afternoon|week|month|sprint)|for now|temporar(?:y|ily))\b/i;

const SOURCE_FILE =
  "\\.(?:[cm]?[jt]sx?|py|go|rs|java|kt|swift|rb|cc?|cpp|hh?|hpp|cs|php|vue|svelte|s?css|html|json|ya?ml|toml|md|sql|sh)";
const CODE_TRIVIA: ReadonlyArray<RegExp> = [
  new RegExp(`${SOURCE_FILE}:\\d+`, "i"),
  /(?:^|\s)at \S.*:\d+:\d+\)?/,
  /\bFile "[^"]+", line \d+/,
  /\bTraceback \(most recent call last\)/,
];
const CODE_LOCATION =
  /\b(?:function|method|class|component|hook|type|interface|constant|const|variable|module)\s+(\S+)\s+(?:is|lives|sits)\s+(?:defined |located |implemented |declared )?in\s+(\S+)/i;
const IDENTIFIER = /[a-z][A-Z]|_|\(\)|`|\$/;
const ENDS_IN_SOURCE_FILE = new RegExp(`${SOURCE_FILE}\\b`, "i");

/** "function parseHlc is in hlc.ts", but not "the component library lives in packages/ui". */
const isCodeLocation = (text: string) => {
  const match = CODE_LOCATION.exec(text);
  return match !== null && (IDENTIFIER.test(match[1]!) || ENDS_IN_SOURCE_FILE.test(match[2]!));
};

/**
 * Whether one passage holds at least 80% of the statement's trigrams. Checked per passage: a whole
 * README contains nearly every English trigram.
 */
const isInDocs = (statement: string, passages: ReadonlyArray<string>) => {
  const grams = [...trigrams(statement.replace(/[`*_]/g, "").replace(/[.!]+$/, ""))].map((gram) =>
    gram.trim(),
  );
  const allowedMisses = Math.floor(grams.length * (1 - REPO_DOCS_CONTAINMENT));
  return passages.some((passage) => {
    const text = passage.toLowerCase();
    let misses = 0;
    for (const gram of grams) {
      if (!text.includes(gram)) misses += 1;
      if (misses > allowedMisses) return false;
    }
    return true;
  });
};

/**
 * Pure gate in front of agent, extractor and import writes. The user's own statements and explicit
 * requests always pass; the store checks everything for secrets before this runs.
 */
export const admit = (input: AdmissionInput): AdmissionResult => {
  if (input.origin === "user" || input.explicit === true) return { status: "ok" };
  const text = input.statement;
  // Before the transient rules: a stack frame's line numbers can look like either.
  if (CODE_TRIVIA.some((pattern) => pattern.test(text)) || isCodeLocation(text)) {
    return { status: "rejected", reason: "code_trivia" };
  }
  if (TRANSIENT.some((pattern) => pattern.test(text)) || hasGitSha(text)) {
    return { status: "rejected", reason: "transient_task" };
  }
  if (input.slot === undefined && new Set(tokenize(text)).size < MIN_CONTENT_TOKENS) {
    return { status: "rejected", reason: "uninformative" };
  }
  if (input.repoDocs !== undefined && isInDocs(text, input.repoDocs)) {
    return { status: "rejected", reason: "repo_docs" };
  }
  if (TIME_BOUND.test(text)) return { status: "review", reason: "transient_task" };
  return { status: "ok" };
};
