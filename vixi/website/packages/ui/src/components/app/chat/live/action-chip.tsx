"use client";
// A sent card click, shown in the thread as a small chip on your side ("Chose: Keep both · auth.ts"), not the raw line.
// A Connect card's continuation line (`[connection google] connected Google …`) shows as "Connected Google".
import { parseConnectLine } from "@hermes/protocol";
import { useT } from "../../../i18n/provider";
import { UiGlyph } from "../tool-icons";
import { useLiveIndex } from "./context";
import { chipFor } from "./logic";

export interface Chip { kind: "card" | "connect"; text: string }

/** The chip for a user message that is a card click or a connection line, else null. */
export function useActionChip(content: string): Chip | null {
  const { cards } = useLiveIndex();
  if (content.startsWith("[card ")) { const text = chipFor(content, cards); return text ? { kind: "card", text } : null; }
  if (content.startsWith("[connection ")) { const c = parseConnectLine(content); return c ? { kind: "connect", text: c.name } : null; }
  return null;
}

export function ActionChip({ chip }: { chip: Chip }) {
  const t = useT("app.chat.live");
  const tc = useT("app.chat.connect");
  return (
    <li className="vx-rise flex justify-end" data-role="user" data-testid={chip.kind === "connect" ? "connect-chip" : "live-action-chip"}>
      <span className="badge lc-chip"><UiGlyph name="check" className="size-3.5 shrink-0" strokeWidth={2.2} /><span className="min-w-0 truncate">{chip.kind === "connect" ? tc("chip", { name: chip.text }) : t("chose", { text: chip.text })}</span></span>
    </li>
  );
}
