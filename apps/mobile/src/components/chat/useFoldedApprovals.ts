// S2: which answered command cards fold into their finished "Ran a command" row, and the quiet status each row shows
// ("Allowed once"). Shared by the chat thread (Chat.tsx) and the Home tab's last-turn preview, so neither stacks cards.
import { useMemo } from "react";
import { describeTool } from "@hermes/client";
import type { Turn } from "@/lib/turns";
import { approvalResultText } from "./ApprovalCard";
import { foldApprovals } from "./approvalFold";

export function useFoldedApprovals(t: { approvals?: Turn["approvals"]; steps: readonly Turn["steps"][number][] }): { folded: Map<number, string>; answered: Map<string, string> } {
  const folded = useMemo(() => foldApprovals(t.approvals ?? [], t.steps, (c) => describeTool(c.name, c.args, c.preview).category === "terminal"), [t.approvals, t.steps]);
  const answered = useMemo(() => {
    const m = new Map<string, string>();
    for (const [k, id] of folded) { const text = approvalResultText(t.approvals![k]!); if (text) m.set(id, text); }
    return m;
  }, [folded, t.approvals]);
  return { folded, answered };
}
