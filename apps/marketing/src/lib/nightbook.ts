import json from "../data/nightbook-bench.json";

/** Turn this on when every number is in: from then on the build fails if the page shows one that is missing. */
export const COMPLETE = false;

type Missing<T> = T | null;

interface Compared {
  name: string;
  found: ReadonlyArray<{ once: number; opened: number }>;
  answerTokens: number;
  sessionTokens: number;
  silent: number;
}

/** Made by `scripts/sync-nightbook.mjs`. What has not been measured yet is null. */
interface Bench extends Omit<typeof json, "study" | "cost" | "compare" | "films"> {
  study: Record<"conversationShare" | "onlyConversation" | "everything", Missing<number>>;
  cost: Record<"sessionTokens" | "answerTokens" | "questionMs" | "sessionKb", Missing<number>>;
  compare: Missing<{ sets: readonly string[]; tools: readonly Compared[] }>;
  films: Record<"tell-one-ask-another" | "setup" | "a-fact-changes", Missing<string>>;
}

export const bench = json as Bench;

/** Every value that can be missing goes through this on its way to the page. */
export function given<T>(value: Missing<T>, name: string): Missing<T> {
  if (value === null && COMPLETE)
    throw new Error(`The Nightbook page shows ${name}, which is missing in nightbook-bench.json`);
  return value;
}
