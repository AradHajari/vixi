// Connections page grouping rules, pure (testable without React).
import type { Connection } from "@hermes/client";

/**
 * Where a connection sorts on the Connections page: 0 = Connected (connected or needing attention, Computers and Chrome
 * included), 1 = you can connect it, 2 = this server can't offer it yet. The header count uses the same rule (QA #20).
 */
export function connectionRank(c: Pick<Connection, "state">, unconfigured: boolean): 0 | 1 | 2 {
  return unconfigured ? 2 : c.state === "connected" || c.state === "needs_attention" ? 0 : 1;
}
/** How many connections the Connected group lists, over the whole (unfiltered) list. */
export function connectedCountOf<C extends Pick<Connection, "state">>(list: readonly C[] | null | undefined, unconfigured: (c: C) => boolean): number {
  return list?.filter((c) => connectionRank(c, unconfigured(c)) === 0).length ?? 0;
}
