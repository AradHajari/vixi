// From a raw chat message to the sentences the user actually wrote.
import { captureGate } from "../core/capture.ts";
import type { MemoryKind } from "../core/ops.ts";
import { MAX_MEMORY_TEXT } from "../core/store.ts";

/** Past this a message is a pasted document or a brief, not the user talking. */
const MAX_MESSAGE_CHARS = 8_000;

// Hosts wrap what they inject in snake_case or kebab-case tags (`<system-reminder>`,
// `<t3_code_instructions>`, `<memory_context>`, `<pasted_content id="…">`).
const TAG = String.raw`[a-z][a-z0-9]*(?:[_-][a-z0-9]+)+|skill|INSTRUCTIONS`;
const INJECTED_BLOCK = new RegExp(String.raw`<(${TAG})(?:\s[^<>]*)?>[\s\S]*?</\1>`, "g");
const STRAY_CLOSE = new RegExp(String.raw`^[\s\S]*</(?:${TAG})>`);
const STRAY_OPEN = new RegExp(String.raw`<(?:${TAG})(?:\s[^<>]*)?>[\s\S]*$`);

/** Notes hosts put in front of messages no person typed, compaction summaries and slash commands. */
const NOT_TYPED = [
  /^\[[^\]\n]{0,300}\bnot (?:from )?the user\b/,
  /^This session is being continued from a previous conversation/,
  /^# AGENTS\.md instructions/,
  /^Caveat: The messages below/,
  /^\[(?:Request interrupted|Image:)/,
  /^\/[a-z]/i,
];

/** The user's own words, or "" when none of the message is theirs. */
export const typedText = (raw: string): string => {
  let text = raw;
  // Blocks can nest inside a different tag; each pass strips one level.
  for (let previous = ""; previous !== text;) {
    previous = text;
    text = text.replace(INJECTED_BLOCK, "\n");
  }
  // A leftover tag means a block was cut or quoted another: keep only what is surely outside it.
  text = text.replace(STRAY_CLOSE, "").replace(STRAY_OPEN, "").trim();
  if (text.length > MAX_MESSAGE_CHARS || NOT_TYPED.some((pattern) => pattern.test(text))) return "";
  return text;
};

const LIST_MARKER = /^\\?(?:[-*+•]|\d+[.)])\s+/;
/** People rarely type the question mark. */
const QUESTION =
  /^(?:so |and |but |ok |hey )?(?:what|why|how|who|where|when|which|can|could|should|would|does|do|did|is|are|was|were|will)\b|\b(?:what|why|which|how|can|could|should|would) (?:\w+ )?(?:i|we|you)\b/i;

/** Sentences worth a look: durable by the capture gate, secret-free and short enough to store. */
export const durableSentences = (text: string): ReadonlyArray<string> =>
  text
    .replace(/```[\s\S]*?(?:```|$)/g, "\n")
    .split("\n")
    .filter((line) => !line.trimStart().startsWith(">"))
    .flatMap((line) =>
      line
        .trim()
        .replace(LIST_MARKER, "")
        .replace(/\\$/, "")
        .split(/(?<=[.!?])\s+/),
    )
    .map((sentence) => sentence.replace(/\s+/g, " ").trim())
    .filter(
      (sentence) =>
        sentence.length <= MAX_MEMORY_TEXT &&
        !(QUESTION.test(sentence) && !/^do(?:n't| not)\b/i.test(sentence)) &&
        captureGate(sentence).ok,
    );

const STRONG_CUES = [
  /\bremember (?:that|this)\b/,
  /\bfrom now on\b/,
  /\bgoing forward\b/,
  /\bmy name is\b/,
  /\bcall me\b/,
  /^(?:please )?(?:always|never)\b/,
];
const CLEAR_CUES = [
  /\b(?:i|we) (?:\w+ )?(?:prefer|always|never|usually|tend to)\b/,
  /\bwe (?:\w+ )?(?:use|deploy|agreed|decided|standardi[sz]e)\b/,
  /\bmy (?:role|job|title|time ?zone|team|company|employer|preferred|favou?rite)\b/,
  /(?<!feels? like )\bi (?:really |usually )?(?:like|love|hate|dislike|avoid)\b/,
  /\bi(?:'m| am) an? [a-z]/,
  /\bi (?:work|live) (?:at|as|on|for|in)\b/,
  /\bour (?:stack|conventions?|style|policy)\b/,
  /\b(?:you|agents?) (?:should|must) (?:always|never)\b/,
];

/** 3 for an explicit standing instruction, 2 for a plain preference or fact, 1 for a passing cue. */
export const cueStrength = (sentence: string): number => {
  const lower = sentence.toLowerCase().replaceAll("’", "'");
  if (STRONG_CUES.some((cue) => cue.test(lower))) return 3;
  return CLEAR_CUES.some((cue) => cue.test(lower)) ? 2 : 1;
};

export const statementKind = (sentence: string): MemoryKind => {
  const lower = sentence.toLowerCase();
  if (/\b(?:prefers?|preferred|likes?|love|hate|dislike|favou?rite|rather)\b/.test(lower)) {
    return "preference";
  }
  if (/\b(?:decided|agreed|chose|going with)\b/.test(lower)) return "decision";
  if (/\b(?:always|never|must|should|don't|do not|from now on|going forward)\b/.test(lower)) {
    return "rule";
  }
  return "fact";
};
