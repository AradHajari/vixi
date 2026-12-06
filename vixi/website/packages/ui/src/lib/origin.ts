// Where a new chat executes (cross-device contract): this paired computer when the shell runs beside its node, else the cloud.
import { CLOUD_ORIGIN, type ComputerNode, type HermesClient, type Origin } from "@hermes/client";
import type { Host } from "../platform/host";

/** What a desktop shell reports about the node running beside it. */
export type LocalNode = { nodeId: string; name: string; os: "macos" | "windows" | "linux" };

/**
 * The origin for this shell given the account's computers (the device store's list): control knows the node by its
 * device id, which the computers list carries next to `node_id`. No local node, or not in the list (unpaired) = cloud.
 */
export function originFrom(computers: readonly ComputerNode[] | null | undefined, local: LocalNode | null | undefined): Origin {
  if (!local?.nodeId) return CLOUD_ORIGIN;
  const me = computers?.find((n) => n.node_id === local.nodeId);
  return me ? { kind: "node", deviceId: me.id, name: me.name || local.name, os: local.os } : CLOUD_ORIGIN;
}

/**
 * Whether `originFrom` can be trusted. False on a desktop shell whose last lookup failed: the shell did not answer, or it
 * has a node but the computers never loaded from the instance (Vixi was waking, the read failed), so "cloud" is only a
 * guess. The caller resolves again before it creates a chat.
 */
export function originSettled(reader: { has: boolean; known: () => LocalNode | null; settled: () => boolean }, source: "live" | "paired" | null): boolean {
  if (!reader.has) return true;
  if (!reader.settled()) return false;
  return !reader.known() || source === "live";
}

/**
 * This shell's local node, asked again after a failure: one failed call (the shell still starting) must not make every
 * new chat of the session a cloud chat. Null on web and mobile. `settled()` = the shell answered (with a node, or with
 * "none"); false after a failed call, so the caller knows the cloud answer is only a guess and asks again.
 */
export function localNodeReader(host: Pick<Host, "localNode">) {
  let known: LocalNode | null = null;
  let answered = !host.localNode;
  let inflight: Promise<LocalNode | null> | null = null;
  return {
    has: !!host.localNode,
    known: () => known,
    settled: () => answered,
    async get(): Promise<LocalNode | null> {
      if (!host.localNode) return null;
      if (known) return known;
      inflight ??= host.localNode()
        .then((l) => { answered = true; if (l?.nodeId) known = l; return known; }, () => { answered = false; return null; })
        .finally(() => { inflight = null; });
      return inflight;
    },
  };
}

/**
 * One-shot lookup straight from the server (kept for callers without the device store). Anything missing (web, mobile,
 * unpaired, node offline) gives the cloud origin; a failed lookup does too, so do not cache its answer.
 */
export async function resolveOrigin(client: Pick<HermesClient, "computers">, host: Pick<Host, "localNode">): Promise<Origin> {
  if (!host.localNode) return CLOUD_ORIGIN;
  try {
    const local = await host.localNode();
    if (!local?.nodeId) return CLOUD_ORIGIN;
    return originFrom(await client.computers(), local);
  } catch {
    return CLOUD_ORIGIN;
  }
}
