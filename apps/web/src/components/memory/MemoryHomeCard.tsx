import type { EnvironmentId, MemoryListInput, MemorySyncStatus } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { part, plural, T, useGT } from "gt-react";
import { ArrowUpRightIcon, BrainIcon } from "lucide-react";

import { useHiddenNavigationEntries } from "../../hooks/useHiddenNavigationEntries";
import { useMemorySupported, memoryEnvironment } from "../../state/memory";
import { useEnvironmentQuery } from "../../state/query";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";

const HOT_MEMORIES: MemoryListInput = { tiers: ["hot"], limit: 3 };
// Personal memories are about the user, so naming them as the subject adds nothing.
const SELF_ENTITY_ID = "self";

/** Shown under the new-thread composer; hiding Memory from the sidebar hides it too. */
export function MemoryHomeCard({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const supported = useMemorySupported(environmentId);
  const [hiddenEntries] = useHiddenNavigationEntries();
  if (!supported || hiddenEntries.includes("memory")) return null;
  return <MemoryHomeCardContent environmentId={environmentId} />;
}

function MemoryHomeCardContent({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const navigate = useNavigate();
  const overview = useEnvironmentQuery(
    memoryEnvironment.overview({ environmentId, input: HOT_MEMORIES }),
  ).data;
  const sync = useEnvironmentQuery(memoryEnvironment.syncStatus({ environmentId, input: {} })).data;
  if (overview === null) return null;
  const count = overview.stats.byState.active;
  const pinned = overview.stats.byTier.core;
  const hot = overview.stats.byTier.hot;

  return (
    <section
      aria-label={gt`Personal memory`}
      className="flex flex-col gap-2 rounded-xl border bg-card/60 px-3 py-2.5 text-sm shadow-xs/5"
    >
      <div className="flex min-w-0 items-center gap-2">
        <BrainIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <h2 className="shrink-0 font-medium">
          <T>Memory</T>
        </h2>
        <p className="min-w-0 truncate text-xs text-muted-foreground tabular-nums">
          {gt`${plural({ count }, { one: part`${{ count }} memory`, other: part`${{ count }} memories` })} · ${{ pinned }} pinned · ${{ hot }} hot`}
        </p>
        <div className="ms-auto flex shrink-0 items-center gap-1.5">
          {sync === null ? null : <MemorySyncBadge status={sync} />}
          <Button size="xs" variant="ghost" onClick={() => void navigate({ to: "/memory" })}>
            <T>Open memory map</T>
            <ArrowUpRightIcon aria-hidden />
          </Button>
        </div>
      </div>
      {count === 0 ? (
        <p className="text-xs text-muted-foreground">
          <T>No memories yet. Agents keep lasting facts you share, like the tools you prefer.</T>
        </p>
      ) : overview.items.length > 0 ? (
        <ul className="flex flex-col gap-1 border-t pt-2">
          {overview.items.map((item) => (
            <li key={item.id} className="flex min-w-0 items-center gap-2 text-xs">
              <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-primary/70" />
              <span className="min-w-0 truncate text-foreground/90">{item.text}</span>
              {item.subject === null || item.subject.id === SELF_ENTITY_ID ? null : (
                <span className="ms-auto max-w-32 shrink-0 truncate text-muted-foreground">
                  {item.subject.name}
                </span>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-muted-foreground">
          <T>Nothing is hot right now. Memories warm up as agents recall them.</T>
        </p>
      )}
    </section>
  );
}

function MemorySyncBadge({ status }: { readonly status: MemorySyncStatus }) {
  const gt = useGT();
  if (status.lastError !== null) {
    return <Badge variant="error">{gt`Sync error`}</Badge>;
  }
  if (!status.enabled) {
    return <Badge variant="outline">{gt({ context: "memory sync status" })`Local only`}</Badge>;
  }
  if (status.syncing) return <Badge variant="info">{gt`Syncing…`}</Badge>;
  if (status.pendingOps > 0) {
    return <Badge variant="outline">{gt`${status.pendingOps} changes waiting`}</Badge>;
  }
  return <Badge variant="success">{gt({ context: "memory sync status" })`Synced`}</Badge>;
}
