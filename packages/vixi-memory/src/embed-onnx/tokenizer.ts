/**
 * BERT uncased WordPiece, matching Hugging Face `BertTokenizer` with `do_lower_case=true`
 * (lowercase, strip accents, split punctuation and CJK, greedy longest-match `##` pieces).
 */

export interface Encoding {
  readonly ids: ReadonlyArray<number>;
}

export interface WordPieceTokenizer {
  readonly vocabSize: number;
  readonly encode: (text: string, maxLength?: number) => Encoding;
}

const MAX_WORD_CHARS = 100;
const CONTROL = /\p{C}/u;
const WHITESPACE = /[ \t\n\r\p{Zs}]/u;
const MARK = /\p{Mn}/gu;
const UNICODE_PUNCT = /\p{P}/u;

const isPunctuation = (char: string): boolean => {
  const cp = char.codePointAt(0)!;
  return (
    (cp >= 33 && cp <= 47) ||
    (cp >= 58 && cp <= 64) ||
    (cp >= 91 && cp <= 96) ||
    (cp >= 123 && cp <= 126) ||
    UNICODE_PUNCT.test(char)
  );
};

const isCjk = (cp: number): boolean =>
  (cp >= 0x4e00 && cp <= 0x9fff) ||
  (cp >= 0x3400 && cp <= 0x4dbf) ||
  (cp >= 0x20000 && cp <= 0x2a6df) ||
  (cp >= 0x2a700 && cp <= 0x2b73f) ||
  (cp >= 0x2b740 && cp <= 0x2b81f) ||
  (cp >= 0x2b820 && cp <= 0x2ceaf) ||
  (cp >= 0xf900 && cp <= 0xfaff) ||
  (cp >= 0x2f800 && cp <= 0x2fa1f);

/** Clean, split CJK, lowercase, strip accents, then split on whitespace and punctuation. */
export const basicTokenize = (text: string): ReadonlyArray<string> => {
  let spaced = "";
  for (const char of text) {
    const cp = char.codePointAt(0)!;
    if (cp === 0 || cp === 0xfffd) continue;
    if (WHITESPACE.test(char)) spaced += " ";
    else if (CONTROL.test(char)) continue;
    else if (isCjk(cp)) spaced += ` ${char} `;
    else spaced += char;
  }
  const tokens: Array<string> = [];
  for (const word of spaced.split(" ")) {
    if (word === "") continue;
    const normalized = word.toLowerCase().normalize("NFD").replace(MARK, "");
    let current = "";
    for (const char of normalized) {
      if (isPunctuation(char)) {
        if (current !== "") tokens.push(current);
        tokens.push(char);
        current = "";
      } else {
        current += char;
      }
    }
    if (current !== "") tokens.push(current);
  }
  return tokens;
};

export const parseVocab = (text: string): ReadonlyMap<string, number> => {
  const vocab = new Map<string, number>();
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  for (const [index, line] of lines.entries()) {
    if (!vocab.has(line)) vocab.set(line, index);
  }
  return vocab;
};

export const createWordPieceTokenizer = (
  vocab: ReadonlyMap<string, number>,
): WordPieceTokenizer => {
  const special = (token: string) => {
    const id = vocab.get(token);
    if (id === undefined) throw new Error(`Vocabulary is missing ${token}.`);
    return id;
  };
  const cls = special("[CLS]");
  const sep = special("[SEP]");
  const unk = special("[UNK]");

  const wordPiece = (word: string, out: Array<number>) => {
    const chars = Array.from(word);
    if (chars.length > MAX_WORD_CHARS) {
      out.push(unk);
      return;
    }
    const pieces: Array<number> = [];
    let start = 0;
    while (start < chars.length) {
      let end = chars.length;
      let found: number | undefined;
      while (start < end) {
        const piece = (start > 0 ? "##" : "") + chars.slice(start, end).join("");
        found = vocab.get(piece);
        if (found !== undefined) break;
        end -= 1;
      }
      if (found === undefined) {
        out.push(unk);
        return;
      }
      pieces.push(found);
      start = end;
    }
    out.push(...pieces);
  };

  return {
    vocabSize: vocab.size,
    encode: (text, maxLength = 512) => {
      const body: Array<number> = [];
      for (const word of basicTokenize(text)) {
        wordPiece(word, body);
        if (body.length >= maxLength - 2) break;
      }
      return { ids: [cls, ...body.slice(0, Math.max(0, maxLength - 2)), sep] };
    },
  };
};
