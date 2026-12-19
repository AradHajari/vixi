import { useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentId,
  MemoryAction,
  MemoryDetail,
  MemoryItem,
  MemoryKind,
  MemoryState,
  MemoryTier,
  ThreadId,
} from "@t3tools/contracts";
import { MEMORY_TEXT_MAX_LENGTH } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { msg, part, plural, T, useGT, useMessages, type Msg } from "gt-react";
import { PinIcon } from "lucide-react";
import { useState } from "react";

import { useFormattingLocale } from "~/i18n/I18nProvider";
import { cn } from "../../lib/utils";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { memoryEnvironment, useMemorySupported } from "../../state/memory";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { AppRouteModal, AppRouteModalClose } from "../AppRouteModal";
import { getAppModalReturnThreadTarget } from "../sidebar/mainAppLocation";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { ScrollArea } from "../ui/scroll-area";
import { Textarea } from "../ui/textarea";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../WorkspaceBreadcrumb";
import { WorkspacePageContainer } from "../WorkspacePageContainer";

const KIND_LABELS: Readonly<Record<MemoryKind, string | Msg>> = {
  relation: msg({ context: "memory kind" })`Relation`,
  preference: msg({ context: "memory kind" })`Preference`,
  fact: msg({ context: "memory kind" })`Fact`,
  rule: msg({ context: "memory kind" })`Rule`,
  procedure: msg({ context: "memory kind" })`Procedure`,
  decision: msg({ context: "memory kind" })`Decision`,
  insight: msg({ context: "memory kind" })`Insight`,
};

const TIER_LABELS: Readonly<Record<MemoryTier, string | Msg>> = {
  core: msg({ context: "memory strength" })`Core`,
  hot: msg({ context: "memory strength" })`Strong`,
  warm: msg({ context: "memory strength" })`Steady`,
  cool: msg({ context: "memory strength" })`Fading`,
  dormant: msg({ context: "memory strength" })`Dormant`,
};

const STATE_OPTIONS: ReadonlyArray<{ readonly value: MemoryState; readonly label: string | Msg }> =
  [
    { value: "active", label: msg({ context: "memory filter" })`Active` },
    { value: "superseded", label: msg({ context: "memory filter" })`Replaced` },
    { value: "archived", label: msg({ context: "memory filter" })`Archived` },
  ];

const EMPTY_ITEMS: ReadonlyArray<MemoryItem> = [];

/** The thread Memory opened over, so the primer preview shows what that thread's agent sees. */
function useMemoryTarget(): {
  readonly environmentId: EnvironmentId | null;
  readonly threadId: ThreadId | null;
} {
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const [target] = useState(getAppModalReturnThreadTarget);
  if (target?.kind === "server") {
    return { environmentId: target.threadRef.environmentId, threadId: target.threadRef.threadId };
  }
  return { environmentId: primaryEnvironmentId, threadId: null };
}

export function MemoryPage() {
  const gt = useGT();
  const { environmentId, threadId } = useMemoryTarget();
  const supported = useMemorySupported(environmentId);

  return (
    <AppRouteModal label={gt`Memory`}>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {environmentId !== null && supported ? (
          <MemoryBrowser environmentId={environmentId} threadId={threadId} />
        ) : (
          <>
            <MemoryHeader />
            <WorkspacePageContainer width="wide">
              <p className="text-sm text-muted-foreground">
                {environmentId === null
                  ? gt`Connect an environment to see what agents remember.`
                  : gt`This environment doesn't support memory. Update it to use Memory.`}
              </p>
            </WorkspacePageContainer>
          </>
        )}
      </div>
    </AppRouteModal>
  );
}

function MemoryHeader({ children }: { readonly children?: React.ReactNode }) {
  const gt = useGT();
  return (
    <header className="flex min-h-12 shrink-0 items-center gap-2 border-b ps-5 pe-2">
      <WorkspaceBreadcrumb ariaLabel={gt`Memory breadcrumb`} className="min-w-0 shrink-0">
        <WorkspaceBreadcrumbItem current>
          <h1>
            <T>Memory</T>
          </h1>
        </WorkspaceBreadcrumbItem>
      </WorkspaceBreadcrumb>
      <div className="flex min-w-0 flex-1 items-center justify-end gap-2">{children}</div>
      <AppRouteModalClose />
    </header>
  );
}

function MemoryBrowser({
  environmentId,
  threadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const [query, setQuery] = useState("");
  const [state, setState] = useState<MemoryState>("active");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const trimmedQuery = query.trim();
  const listQuery = useEnvironmentQuery(
    memoryEnvironment.list({
      environmentId,
      input: {
        states: [state],
        limit: 200,
        ...(trimmedQuery === "" ? {} : { query: trimmedQuery }),
      },
    }),
  );
  const items = listQuery.data?.items ?? EMPTY_ITEMS;
  const stats = listQuery.data?.stats;

  return (
    <>
      <MemoryHeader>
        <div className="w-full max-w-64 min-w-0">
          <Input
            size="sm"
            type="search"
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
            placeholder={gt`Search memories`}
            aria-label={gt`Search memories`}
          />
        </div>
        <ToggleGroup
          aria-label={gt`Memory state`}
          variant="segmented"
          value={[state]}
          onValueChange={(next) => {
            const value = STATE_OPTIONS.find((option) => option.value === next[0]);
            if (value) {
              setState(value.value);
              setSelectedId(null);
            }
          }}
        >
          {STATE_OPTIONS.map((option) => (
            <Toggle key={option.value} value={option.value}>
              {m(option.label)}
            </Toggle>
          ))}
        </ToggleGroup>
      </MemoryHeader>
      <div className="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-[minmax(0,1fr)_minmax(18rem,24rem)]">
        <ScrollArea className="min-h-0" observeContent>
          <div className="flex flex-col gap-4 px-5 pt-5 pb-12">
            <RememberForm environmentId={environmentId} threadId={threadId} />
            {stats ? (
              <p className="text-xs text-muted-foreground tabular-nums">
                {gt`${plural(
                  { count: stats.byState.active },
                  {
                    one: part`${{ count: stats.byState.active }} active memory`,
                    other: part`${{ count: stats.byState.active }} active memories`,
                  },
                )}`}
              </p>
            ) : null}
            {listQuery.error ? (
              <p className="text-sm text-destructive-foreground">{listQuery.error}</p>
            ) : items.length === 0 && listQuery.isSuccess ? (
              <p className="py-12 text-center text-sm text-muted-foreground">
                {trimmedQuery !== ""
                  ? gt`No memories match your search.`
                  : state === "active"
                    ? gt`Nothing remembered yet. Agents save lasting preferences and decisions as you work, or add one above.`
                    : gt`Nothing here.`}
              </p>
            ) : (
              <ul className="flex flex-col gap-1" aria-label={gt`Memories`}>
                {items.map((item) => (
                  <MemoryRow
                    key={item.id}
                    item={item}
                    selected={item.id === selectedId}
                    onSelect={() => setSelectedId(item.id === selectedId ? null : item.id)}
                  />
                ))}
              </ul>
            )}
          </div>
        </ScrollArea>
        <aside className="min-h-0 border-t md:border-t-0 md:border-s">
          <ScrollArea className="h-full min-h-0" observeContent>
            <div className="px-5 pt-5 pb-12">
              {selectedId === null ? (
                <PrimerPreview environmentId={environmentId} threadId={threadId} />
              ) : (
                <MemoryInspector
                  key={selectedId}
                  environmentId={environmentId}
                  id={selectedId}
                  onSelect={setSelectedId}
                />
              )}
            </div>
          </ScrollArea>
        </aside>
      </div>
    </>
  );
}

function RememberForm({
  environmentId,
  threadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId | null;
}) {
  const gt = useGT();
  const [statement, setStatement] = useState("");
  const [busy, setBusy] = useState(false);
  const remember = useAtomCommand(memoryEnvironment.remember);
  const canWrite = useAtomValue(memoryEnvironment.remember.permissionAtom(environmentId));
  if (!canWrite) return null;
  const submit = async () => {
    const trimmed = statement.trim();
    if (trimmed === "" || busy) return;
    setBusy(true);
    const outcome = await remember({
      environmentId,
      input: { statement: trimmed, ...(threadId ? { threadId } : {}) },
    });
    setBusy(false);
    if (outcome._tag === "Success") setStatement("");
  };
  return (
    <form
      className="flex gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <Input
        size="sm"
        value={statement}
        maxLength={MEMORY_TEXT_MAX_LENGTH}
        onChange={(event) => setStatement(event.currentTarget.value)}
        placeholder={gt`Remember something, e.g. "I prefer pnpm"`}
        aria-label={gt`New memory`}
      />
      <Button type="submit" size="sm" disabled={busy || statement.trim() === ""}>
        <T>Remember</T>
      </Button>
    </form>
  );
}

function MemoryRow({
  item,
  selected,
  onSelect,
}: {
  readonly item: MemoryItem;
  readonly selected: boolean;
  readonly onSelect: () => void;
}) {
  const m = useMessages();
  return (
    <li>
      <button
        type="button"
        aria-pressed={selected}
        onClick={onSelect}
        className={cn(
          "flex w-full flex-col gap-1.5 rounded-lg border px-3 py-2 text-start outline-hidden ring-ring focus-visible:ring-2 focus-visible:ring-inset",
          selected ? "border-primary/40 bg-accent" : "border-transparent hover:bg-accent/50",
        )}
      >
        <span className="text-sm text-foreground">{item.text}</span>
        <span className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          <Badge size="sm" variant="secondary">
            {m(KIND_LABELS[item.kind])}
          </Badge>
          {item.pinned ? <PinIcon aria-hidden className="size-3" /> : null}
          <WeightBar weight={item.weight} />
          <span>{m(TIER_LABELS[item.tier])}</span>
          <span className="truncate">{scopeLabel(item.scope)}</span>
        </span>
      </button>
    </li>
  );
}

function WeightBar({ weight }: { readonly weight: number }) {
  return (
    <span aria-hidden className="inline-block h-1 w-10 overflow-hidden rounded-full bg-muted">
      <span
        className="block h-full rounded-full bg-primary"
        style={{ width: `${Math.round(Math.min(1, Math.max(0, weight)) * 100)}%` }}
      />
    </span>
  );
}

function slotLabel(slot: string): string {
  return (slot.split(".").at(-1) ?? slot).replaceAll("_", " ").toLowerCase();
}

function scopeLabel(scope: string): string {
  const separator = scope.indexOf(":");
  return separator === -1 ? scope : scope.slice(separator + 1) || scope;
}

function PrimerPreview({
  environmentId,
  threadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId | null;
}) {
  const gt = useGT();
  const primerQuery = useEnvironmentQuery(
    memoryEnvironment.primer({ environmentId, input: threadId ? { threadId } : {} }),
  );
  const primer = primerQuery.data;
  return (
    <section className="flex flex-col gap-3" aria-label={gt`Primer preview`}>
      <div className="flex flex-col gap-1">
        <h2 className="text-sm font-medium">
          <T>What agents see</T>
        </h2>
        <p className="text-xs text-muted-foreground">
          {threadId
            ? gt`Added to the first message of each agent session in this thread. Select a memory to inspect it.`
            : gt`Added to the first message of each agent session. Select a memory to inspect it.`}
        </p>
      </div>
      {primerQuery.error ? (
        <p className="text-sm text-destructive-foreground">{primerQuery.error}</p>
      ) : primer && primer.ids.length > 0 ? (
        <>
          <pre className="rounded-lg border bg-muted/40 p-3 font-mono text-xs whitespace-pre-wrap break-words">
            {primer.text}
          </pre>
          <p className="text-xs text-muted-foreground tabular-nums">
            {gt`About ${{ tokens: primer.tokens }} tokens`}
          </p>
        </>
      ) : primer ? (
        <p className="text-sm text-muted-foreground">
          {gt`Nothing strong enough to include yet. Pinned memories and ones reinforced often show up here.`}
        </p>
      ) : null}
    </section>
  );
}

function MemoryInspector({
  environmentId,
  id,
  onSelect,
}: {
  readonly environmentId: EnvironmentId;
  readonly id: string;
  readonly onSelect: (id: string | null) => void;
}) {
  const gt = useGT();
  const detailQuery = useEnvironmentQuery(memoryEnvironment.get({ environmentId, input: { id } }));
  const detail = detailQuery.data;
  const [draft, setDraft] = useState<string | null>(null);
  if (detailQuery.error) {
    return <p className="text-sm text-destructive-foreground">{detailQuery.error}</p>;
  }
  if (detail === null) return null;
  return (
    <section className="flex flex-col gap-5" aria-label={gt`Memory details`}>
      {draft === null ? (
        <>
          <p className="text-base text-foreground">{detail.memory.text}</p>
          <InspectorActions
            environmentId={environmentId}
            memory={detail.memory}
            onEdit={() => setDraft(detail.memory.text)}
            onSelect={onSelect}
          />
        </>
      ) : (
        <InspectorEditor
          environmentId={environmentId}
          memory={detail.memory}
          draft={draft}
          onDraftChange={setDraft}
          onSelect={onSelect}
        />
      )}
      <InspectorFacts detail={detail} />
      <InspectorSources environmentId={environmentId} detail={detail} />
      <InspectorHistory detail={detail} onSelect={onSelect} />
    </section>
  );
}

function InspectorEditor({
  environmentId,
  memory,
  draft,
  onDraftChange: setDraft,
  onSelect,
}: {
  readonly environmentId: EnvironmentId;
  readonly memory: MemoryItem;
  readonly draft: string;
  readonly onDraftChange: (draft: string | null) => void;
  readonly onSelect: (id: string | null) => void;
}) {
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const correct = useAtomCommand(memoryEnvironment.correct);
  const save = async () => {
    const statement = draft.trim();
    if (statement === "" || statement === memory.text) {
      setDraft(null);
      return;
    }
    setBusy(true);
    const outcome = await correct({ environmentId, input: { id: memory.id, statement } });
    setBusy(false);
    if (outcome._tag === "Success") {
      setDraft(null);
      onSelect(outcome.value.memory.id);
    }
  };
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <Textarea
        value={draft}
        maxLength={MEMORY_TEXT_MAX_LENGTH}
        onChange={(event) => setDraft(event.currentTarget.value)}
        aria-label={gt`Corrected memory`}
        autoFocus
      />
      <p className="text-xs text-muted-foreground">
        {gt`Saving keeps the old version in history and replaces it from now on.`}
      </p>
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="outline" onClick={() => setDraft(null)}>
          <T>Cancel</T>
        </Button>
        <Button type="submit" size="sm" disabled={busy}>
          <T>Save</T>
        </Button>
      </div>
    </form>
  );
}

function InspectorActions({
  environmentId,
  memory,
  onEdit,
  onSelect,
}: {
  readonly environmentId: EnvironmentId;
  readonly memory: MemoryItem;
  readonly onEdit: () => void;
  readonly onSelect: (id: string | null) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [confirmErase, setConfirmErase] = useState(false);
  const act = useAtomCommand(memoryEnvironment.action);
  const canWrite = useAtomValue(memoryEnvironment.action.permissionAtom(environmentId));
  if (!canWrite) return null;
  const run = async (action: MemoryAction) => {
    setBusy(true);
    const outcome = await act({ environmentId, input: { id: memory.id, action } });
    setBusy(false);
    if (outcome._tag === "Success" && action === "erase") {
      setConfirmErase(false);
      onSelect(null);
    }
  };
  const archived = memory.state === "archived";
  return (
    <div className="flex flex-wrap gap-1.5">
      {memory.state === "active" ? (
        <Button size="xs" variant="outline" disabled={busy} onClick={onEdit}>
          <T>Edit</T>
        </Button>
      ) : null}
      <Button
        size="xs"
        variant="outline"
        disabled={busy}
        onClick={() => void run(memory.pinned ? "unpin" : "pin")}
      >
        {memory.pinned ? <T>Unpin</T> : <T>Pin</T>}
      </Button>
      {archived ? null : (
        <>
          <Button size="xs" variant="outline" disabled={busy} onClick={() => void run("boost")}>
            <T>Strengthen</T>
          </Button>
          <Button size="xs" variant="outline" disabled={busy} onClick={() => void run("decay")}>
            <T>Weaken</T>
          </Button>
        </>
      )}
      <Button
        size="xs"
        variant="outline"
        disabled={busy}
        onClick={() => void run(archived ? "restore" : "archive")}
      >
        {archived ? <T>Restore</T> : <T>Archive</T>}
      </Button>
      <Button
        size="xs"
        variant="destructive-outline"
        disabled={busy}
        onClick={() => setConfirmErase(true)}
      >
        <T>Erase</T>
      </Button>
      <AlertDialog
        open={confirmErase}
        onOpenChange={(open) => {
          if (!open && !busy) setConfirmErase(false);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>Erase this memory?</T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>
                Its text is removed from this computer's memory and its history. Archive it instead
                if you might want it back.
              </T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose disabled={busy} render={<Button variant="outline" disabled={busy} />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button variant="destructive" disabled={busy} onClick={() => void run("erase")}>
              <T>Erase</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </div>
  );
}

function InspectorFacts({ detail }: { readonly detail: MemoryDetail }) {
  const gt = useGT();
  const m = useMessages();
  const dateFormat = new Intl.DateTimeFormat(useFormattingLocale(), { dateStyle: "medium" });
  const { memory } = detail;
  const rows: ReadonlyArray<readonly [string, string]> = [
    [gt`Kind`, m(KIND_LABELS[memory.kind])],
    [gt`Applies to`, scopeLabel(memory.scope)],
    ...(memory.slot ? [[gt`Topic`, slotLabel(memory.slot)] as const] : []),
    [gt`Strength`, `${m(TIER_LABELS[memory.tier])} · ${Math.round(memory.weight * 100)}%`],
    [
      gt`Valid`,
      memory.validTo === null
        ? gt`Since ${{ from: dateFormat.format(memory.validFrom) }}`
        : `${dateFormat.format(memory.validFrom)} – ${dateFormat.format(memory.validTo)}`,
    ],
    [
      gt`Reinforced`,
      gt`${plural(
        { count: memory.reinforcements },
        {
          one: part`${{ count: memory.reinforcements }} time`,
          other: part`${{ count: memory.reinforcements }} times`,
        },
      )}`,
    ],
    [gt`Saved by`, memory.origin === "user" ? gt`You` : gt`An agent`],
  ];
  return (
    <div className="flex flex-col gap-3">
      <WeightSparkline series={detail.weightSeries} />
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-xs">
        {rows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="truncate text-foreground">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function WeightSparkline({ series }: { readonly series: MemoryDetail["weightSeries"] }) {
  const gt = useGT();
  const weights = series.map((point) => point.weight);
  if (series.length < 2 || Math.max(...weights) - Math.min(...weights) < 0.02) return null;
  const first = series[0]!.at;
  const span = Math.max(1, series.at(-1)!.at - first);
  const points = series
    .map((point) => `${((point.at - first) / span) * 100},${(1 - point.weight) * 24 + 2}`)
    .join(" ");
  return (
    <svg
      role="img"
      aria-label={gt`Strength over time`}
      viewBox="0 0 100 28"
      preserveAspectRatio="none"
      className="h-7 w-full text-primary"
    >
      <polyline
        points={points}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

function InspectorSources({
  environmentId,
  detail,
}: {
  readonly environmentId: EnvironmentId;
  readonly detail: MemoryDetail;
}) {
  const gt = useGT();
  const dateFormat = new Intl.DateTimeFormat(useFormattingLocale(), {
    dateStyle: "short",
    timeStyle: "short",
  });
  const sources = detail.episodes.filter(
    (episode) =>
      episode.threadId !== null || (episode.quote !== null && episode.quote !== detail.memory.text),
  );
  if (sources.length === 0) return null;
  return (
    <div className="flex flex-col gap-1.5">
      <h3 className="text-xs font-medium text-muted-foreground">
        <T>Sources</T>
      </h3>
      <ul className="flex flex-col gap-1 text-xs">
        {sources.map((episode) => (
          <li key={episode.id} className="flex flex-col gap-0.5">
            <span className="text-muted-foreground">
              {dateFormat.format(episode.at)}
              {episode.provider ? ` · ${episode.provider}` : ""}
            </span>
            {episode.quote && episode.quote !== detail.memory.text ? (
              <q className="text-foreground">{episode.quote}</q>
            ) : null}
            {episode.threadId ? (
              <Link
                to="/$environmentId/$threadId"
                params={{ environmentId, threadId: episode.threadId }}
                className="self-start text-primary underline-offset-2 hover:underline"
              >
                {gt`Open thread`}
              </Link>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

function InspectorHistory({
  detail,
  onSelect,
}: {
  readonly detail: MemoryDetail;
  readonly onSelect: (id: string | null) => void;
}) {
  const dateFormat = new Intl.DateTimeFormat(useFormattingLocale(), { dateStyle: "medium" });
  const others = detail.history.filter((entry) => entry.id !== detail.memory.id);
  if (others.length === 0) return null;
  return (
    <div className="flex flex-col gap-1.5">
      <h3 className="text-xs font-medium text-muted-foreground">
        <T>History</T>
      </h3>
      <ul className="flex flex-col gap-1">
        {others.map((entry) => (
          <li key={entry.id}>
            <button
              type="button"
              onClick={() => onSelect(entry.id)}
              className="flex w-full flex-col rounded-md px-2 py-1 text-start text-xs hover:bg-accent/50"
            >
              <span
                className={cn(entry.state !== "active" && "text-muted-foreground line-through")}
              >
                {entry.text}
              </span>
              <span className="text-muted-foreground">{dateFormat.format(entry.validFrom)}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
