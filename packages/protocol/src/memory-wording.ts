/**
 * How a memory fact reads in the app ("What Vixi knows"). Facts are STORED the way the model reads them: about the user,
 * in the third person ("The user lives in Montreal.", "Alex has been the user's best friend since college.") or, for
 * what the user typed themselves, in the first person ("I'm vegetarian."). The app speaks to the user:
 *
 *   factForYou("The user lives in Montreal.")        → "You live in Montreal."
 *   factForYou("The user's dog is named Biscuit.")    → "Your dog is named Biscuit."
 *   factForYou("I'm vegetarian.")                     → "You're vegetarian."
 *
 * An edit made in that wording goes back in the first person (never "you": in the model's memory block "you" would be
 * the assistant):
 *
 *   factFromYou("You live in Toronto now.")           → "I live in Toronto now."
 *
 * Display only: the stored text stays the fact's identity (edit, delete, move and options all send `fact.text`).
 * Words it can't place are left as they are; a fact that never mentions the user comes back unchanged.
 */

const ADVERBS = new Set([
  "also", "always", "usually", "often", "sometimes", "never", "rarely", "still", "really", "just", "now", "currently", "recently",
  "only", "already", "even", "mostly", "generally", "typically", "regularly", "occasionally", "seldom", "frequently", "actually",
  "finally", "absolutely", "definitely", "strongly", "secretly", "apparently", "reportedly", "no", "longer",
]);

/** Third-person present → base form after "you": "lives" → "live", "goes" → "go", "studies" → "study", "has" → "have". */
const IRREGULAR: Record<string, string> = {
  is: "are", was: "were", has: "have", does: "do", "isn't": "aren't", "wasn't": "weren't", "hasn't": "haven't", "doesn't": "don't",
  "isn’t": "aren’t", "wasn’t": "weren’t", "hasn’t": "haven’t", "doesn’t": "don’t", "'s": "'re", "’s": "’re",
};
const NOT_VERBS = new Set(["this", "his", "its", "always", "towards", "perhaps", "sometimes", "less", "unless", "across", "plus", "yes", "us"]);

function baseForm(w: string): string | null {
  const lower = w.toLowerCase();
  if (lower in IRREGULAR) return IRREGULAR[lower];
  if (NOT_VERBS.has(lower) || !/^[a-z]+s$/.test(lower) || lower.length < 3 || lower.endsWith("ss") || lower.endsWith("us")) return null;
  if (/[^aeiou]ies$/.test(lower)) return lower.slice(0, -3) + "y";                    // studies → study
  if (/(?:ss|sh|ch|x|z|o)es$/.test(lower)) return lower.slice(0, -2);                 // watches → watch, goes → go
  return lower.slice(0, -1);                                                           // lives → live
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const keepCase = (orig: string, next: string) => (orig.charAt(0) === orig.charAt(0).toUpperCase() ? cap(next) : next);

/**
 * After a subject turned into "you"/"You": the next verb agrees ("You live", "you are"), stepping over adverbs
 * ("You usually go"). Returns the rest of the text with that one verb fixed.
 */
function agree(rest: string): string {
  const word = /^(\s+)([A-Za-z]+(?:['’][a-z]+)?|['’]s)\b/;
  let at = 0;
  for (let n = 0; n < 4; n++) {
    const m = word.exec(rest.slice(at));
    if (!m) return rest;
    const w = m[2];
    if (ADVERBS.has(w.toLowerCase())) { at += m[0].length; continue; }   // "You usually go", "You no longer eat"
    const base = baseForm(w);
    if (!base) return rest;
    const from = at + m[1].length;
    return rest.slice(0, from) + keepCase(w, base) + rest.slice(from + w.length);
  }
  return rest;
}

/** A subject before a verb, as opposed to an object ("Dana calls the user"): sentence start or after these words. */
const SUBJECT_BEFORE = /(?:^|[.;:!?]\s+|\b(?:and|but|or|so|because|since|when|while|if|that|although|though|after|before|until|where|whereas|as)\s+|,\s+)$/i;

function thirdToYou(text: string): string {
  let out = "";
  let i = 0;
  const re = /\b(?:[Tt]he user|[Uu]ser)\b(['’]s\b)?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    // "User" alone only at the start of the fact or a sentence ("User prefers tea."), never "a user", "Users", "user id".
    if (!/^[Tt]he/.test(m[0])) {
      const before = text.slice(0, m.index);
      if (!(before === "" || /[.;:!?]\s+$/.test(before))) continue;
    }
    const before = text.slice(i, m.index);
    const atStart = /^\s*$/.test(text.slice(0, m.index)) || /[.;:!?]\s+$/.test(text.slice(0, m.index));
    if (m[1]) {
      out += before + (atStart ? "Your" : "your");
      i = m.index + m[0].length;
      continue;
    }
    const subject = SUBJECT_BEFORE.test(text.slice(0, m.index));
    out += before + (atStart ? "You" : "you");
    i = m.index + m[0].length;
    if (subject) {
      const rest = agree(text.slice(i));
      text = text.slice(0, i) + rest;
      re.lastIndex = i;
    }
  }
  out += text.slice(i);
  return out;
}

/** "them"/"their" that can only mean the user: a fact about the user that names nobody else. */
function pronounsToYou(original: string, text: string): string {
  if (!/^\s*(?:the user|user)\b/i.test(original)) return text;
  const words = original.replace(/^\s*\S+/, "").match(/\b[A-Z][a-z]+\b/g) ?? [];
  const people = /\b(?:mom|mum|mother|dad|father|parents?|sister|brother|sibling|partner|husband|wife|friend|friends|kids?|children|son|daughter|boss|manager|coworkers?|colleagues?|neighbou?rs?|family|team|grand\w+|aunt|uncle|cousin|niece|nephew|they're|people|clients?)\b/i;
  if (words.length || people.test(original)) return text;
  return text
    .replace(/\bthemselves\b/g, "yourself").replace(/\btheirs\b/g, "yours").replace(/\btheir\b/g, "your")
    .replace(/\bThey\b/g, "You").replace(/\bthey\b/g, "you").replace(/\bthem\b/g, "you")
    .replace(/\b(you)\s+(is|was|has|does|isn't|wasn't|hasn't|doesn't)\b/gi, (_, y: string, v: string) => `${y} ${IRREGULAR[v.toLowerCase()]}`);
}

const FIRST_TO_YOU: [RegExp, string][] = [
  [/\bI['’]m\b/g, "You're"], [/\bI am\b/g, "You are"], [/\bI was\b/g, "You were"], [/\bI['’]ve\b/g, "You've"], [/\bI['’]ll\b/g, "You'll"],
  [/\bI['’]d\b/g, "You'd"], [/\bI\b/g, "You"], [/\bmyself\b/gi, "yourself"], [/\bmine\b/gi, "yours"], [/\bmy\b/g, "your"], [/\bMy\b/g, "Your"],
  [/\bme\b/g, "you"],
];

/** A stored fact, worded to the user. */
export function factForYou(text: string): string {
  if (!text) return text;
  if (/\b(?:the user|user)\b/i.test(text)) return pronounsToYou(text, thirdToYou(text));
  if (/^\s*(?:I|I['’]m|I['’]ve|I['’]d|I['’]ll|My|my)\b/.test(text)) {
    let s = text;
    for (const [re, to] of FIRST_TO_YOU) s = s.replace(re, (w) => (to === "You" && w === "I" ? "You" : to));
    // "You" mid-sentence came from "I": lower-case it unless it starts a sentence.
    return s.replace(/([^.!?]\s)You\b/g, "$1you").replace(/([^.!?]\s)You(['’])/g, "$1you$2");
  }
  return text;
}

/** Text the user typed in the "you" wording, back to how memory stores the user's own words (first person). */
export function factFromYou(text: string): string {
  if (!text || !/\b(?:you|your|yours|yourself)\b/i.test(text)) return text;
  let s = text
    .replace(/\byou['’]re\b/gi, (w) => keepCase(w, "I'm")).replace(/\byou['’]ve\b/gi, (w) => keepCase(w, "I've"))
    .replace(/\byou['’]ll\b/gi, (w) => keepCase(w, "I'll")).replace(/\byou['’]d\b/gi, (w) => keepCase(w, "I'd"))
    .replace(/\byourself\b/gi, "myself").replace(/\byours\b/gi, "mine")
    .replace(/\byour\b/gi, (w) => keepCase(w, "my"))
    .replace(/\byou\s+are\b/gi, "I am").replace(/\byou\s+were\b/gi, "I was").replace(/\byou\s+aren['’]t\b/gi, "I'm not")
    .replace(/\byou\s+weren['’]t\b/gi, "I wasn't");
  // Remaining "you": a subject ("you live", start or after and/that/...) is "I", an object ("calls you") is "me".
  s = s.replace(/\byou\b/gi, (w, at: number) => (SUBJECT_BEFORE.test(s.slice(0, at)) ? "I" : "me"));
  return s.replace(/^my\b/, "My").replace(/\bi\b/g, "I");
}
