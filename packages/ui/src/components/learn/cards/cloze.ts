// Card faces (cloze, multiple choice, basic) — pure, shared by review, deck list, print and chat previews.
import type { Card } from "@hermes/protocol";

/** Cloze: "{{c1::mitochondria}} make ATP" → front "[…] make ATP", back with the answer in bold. */
export function clozeFaces(front: string): { front: string; back: string } | null {
  if (!/\{\{c\d+::/.test(front)) return null;
  return {
    front: front.replace(/\{\{c\d+::([^}]*?)(?:::[^}]*)?\}\}/g, "[…]"),
    back: front.replace(/\{\{c\d+::([^}]*?)(?:::[^}]*)?\}\}/g, "**$1**"),
  };
}

export function faces(card: Pick<Card, "kind" | "front_md" | "back_md" | "choices">): { front: string; back: string } {
  if (card.kind === "cloze") {
    const c = clozeFaces(card.front_md);
    if (c) return { front: c.front, back: card.back_md ? `${c.back}\n\n${card.back_md}` : c.back };
  }
  if (card.kind === "mcq" && card.choices?.length) {
    return { front: `${card.front_md}\n\n${card.choices.map((c, i) => `${String.fromCharCode(65 + i)}. ${c.md}`).join("\n\n")}`, back: card.back_md };
  }
  return { front: card.front_md, back: card.back_md };
}
