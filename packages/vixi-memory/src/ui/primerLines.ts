export interface PrimerLine {
  readonly id: string;
  readonly tag: string;
  readonly text: string;
}

/**
 * Pairs each `[tag] text` line of the primer with its memory. Null when the text does not have
 * exactly one such line per id, so the caller can show it as it is.
 */
export const primerLines = (primer: {
  readonly text: string;
  readonly ids: ReadonlyArray<string>;
}): ReadonlyArray<PrimerLine> | null => {
  const lines = primer.text.split("\n").flatMap((line) => {
    const match = /^\[(\w+)\] (.+)$/.exec(line);
    return match ? [{ tag: match[1]!, text: match[2]! }] : [];
  });
  if (lines.length !== primer.ids.length) return null;
  return lines.map((line, index) => ({ id: primer.ids[index]!, ...line }));
};
