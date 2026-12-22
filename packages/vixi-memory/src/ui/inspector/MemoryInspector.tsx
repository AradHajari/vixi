import { msg, part, plural } from "gt-i18n";
import { useState } from "react";

import type { GraphMemory } from "../../core/graph.ts";
import type { MemoryDetail } from "../../core/store.ts";
import type { MemoryView } from "../../core/views.ts";
import type { MemoryAction } from "../client.ts";
import { clamp01, MAX_MEMORY_TEXT, scopeLabel, slotLabel } from "../format.ts";
import { useApp, useLoader } from "../hooks.ts";
import { KIND_LABELS, TIER_LABELS } from "../labels.ts";
import type { MemoryMapSelection } from "../map/types.ts";
import { ConfirmDialog, Sparkline } from "../parts.tsx";

type Select = (selection: MemoryMapSelection) => void;

export function MemoryInspector({
  id,
  row,
  onSelect,
}: {
  readonly id: string;
  /** The memory's map row, which knows how far to trust it. */
  readonly row: GraphMemory | undefined;
  readonly onSelect: Select;
}) {
  const { client, t, revision } = useApp();
  const detail = useLoader(() => client.get(id), [client, id, revision]);
  const [draft, setDraft] = useState<string | null>(null);
  if (detail.error !== null) return <p className="vm-error">{detail.error}</p>;
  if (detail.data === undefined) return <p className="vm-muted">{t(msg("Loading…"))}</p>;
  if (detail.data === null)
    return <p className="vm-muted">{t(msg("This memory no longer exists."))}</p>;
  const { memory } = detail.data;
  return (
    <section className="vm-stack" aria-label={t(msg("Memory details"))}>
      {draft === null ? (
        <>
          <p className="vm-inspector-text">{memory.text}</p>
          {row ? <TrustBadges row={row} onSelect={onSelect} /> : null}
          <InspectorActions
            memory={memory}
            onEdit={() => setDraft(memory.text)}
            onSelect={onSelect}
          />
        </>
      ) : (
        <InspectorEditor
          memory={memory}
          draft={draft}
          onDraftChange={setDraft}
          onSelect={onSelect}
        />
      )}
      <InspectorFacts detail={detail.data} />
      {memory.entities.length > 0 ? (
        <div className="vm-stack-sm">
          <h3 className="vm-subheading">{t(msg("About"))}</h3>
          <div className="vm-chips">
            {memory.entities.map((entity) => (
              <button
                key={entity.id}
                type="button"
                className="vm-chip"
                onClick={() => onSelect({ kind: "entity", id: entity.id })}
              >
                {entity.name}
              </button>
            ))}
          </div>
        </div>
      ) : null}
      <InspectorSources detail={detail.data} />
      <InspectorHistory detail={detail.data} onSelect={onSelect} />
    </section>
  );
}

function TrustBadges({ row, onSelect }: { readonly row: GraphMemory; readonly onSelect: Select }) {
  const { t } = useApp();
  const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
  const { compressedInto, expiresAt } = row;
  const truth = Math.round(clamp01(row.truth) * 100);
  return (
    <div className="vm-chips">
      <span className="vm-badge">{t(msg`Truth ${{ truth }}%`)}</span>
      {row.disputed ? (
        <span className="vm-badge" data-tone="danger">
          {t(msg({ context: "memory badge: contradicted by newer evidence" })`Disputed`)}
        </span>
      ) : null}
      {expiresAt !== null ? (
        <span className="vm-badge" data-tone="warning">
          {t(msg`Expires ${{ date: dateFormat.format(expiresAt) }}`)}
        </span>
      ) : null}
      {compressedInto !== null ? (
        <button
          type="button"
          className="vm-badge vm-badge-link"
          onClick={() => onSelect({ kind: "memory", id: compressedInto })}
        >
          {t(msg("Condensed into an insight"))}
          <span aria-hidden> →</span>
        </button>
      ) : null}
    </div>
  );
}

function InspectorEditor({
  memory,
  draft,
  onDraftChange: setDraft,
  onSelect,
}: {
  readonly memory: MemoryView;
  readonly draft: string;
  readonly onDraftChange: (draft: string | null) => void;
  readonly onSelect: Select;
}) {
  const { client, t, refresh, report } = useApp();
  const [busy, setBusy] = useState(false);
  const save = async () => {
    const statement = draft.trim();
    if (statement === "" || statement === memory.text) {
      setDraft(null);
      return;
    }
    setBusy(true);
    try {
      const result = await client.correct(memory.id, statement);
      setDraft(null);
      refresh();
      if (result.memory !== null) onSelect({ kind: "memory", id: result.memory.id });
    } catch (error) {
      report(error);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="vm-stack-sm"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <textarea
        className="vm-textarea"
        value={draft}
        maxLength={MAX_MEMORY_TEXT}
        onChange={(event) => setDraft(event.currentTarget.value)}
        aria-label={t(msg("Corrected memory"))}
        autoFocus
      />
      <p className="vm-hint">
        {t(msg("Saving keeps the old version in history and replaces it from now on."))}
      </p>
      <div className="vm-row vm-row-end">
        <button type="button" className="vm-button" onClick={() => setDraft(null)}>
          {t(msg("Cancel"))}
        </button>
        <button type="submit" className="vm-button vm-button-primary" disabled={busy}>
          {t(msg("Save"))}
        </button>
      </div>
    </form>
  );
}

function InspectorActions({
  memory,
  onEdit,
  onSelect,
}: {
  readonly memory: MemoryView;
  readonly onEdit: () => void;
  readonly onSelect: Select;
}) {
  const { client, t, refresh, report } = useApp();
  const [busy, setBusy] = useState(false);
  const [confirmErase, setConfirmErase] = useState(false);
  const run = async (action: MemoryAction) => {
    setBusy(true);
    try {
      await client.action(memory.id, action);
      refresh();
      if (action === "erase") {
        setConfirmErase(false);
        onSelect(null);
      }
    } catch (error) {
      report(error);
    } finally {
      setBusy(false);
    }
  };
  const archived = memory.state === "archived";
  return (
    <div className="vm-actions">
      {memory.state === "active" ? (
        <button type="button" className="vm-button vm-button-sm" disabled={busy} onClick={onEdit}>
          {t(msg("Edit"))}
        </button>
      ) : null}
      <button
        type="button"
        className="vm-button vm-button-sm"
        disabled={busy}
        onClick={() => void run(memory.pinned ? "unpin" : "pin")}
      >
        {memory.pinned ? t(msg("Unpin")) : t(msg("Pin"))}
      </button>
      {archived ? null : (
        <>
          <button
            type="button"
            className="vm-button vm-button-sm"
            disabled={busy}
            onClick={() => void run("boost")}
          >
            {t(msg("Strengthen"))}
          </button>
          <button
            type="button"
            className="vm-button vm-button-sm"
            disabled={busy}
            onClick={() => void run("decay")}
          >
            {t(msg("Weaken"))}
          </button>
        </>
      )}
      <button
        type="button"
        className="vm-button vm-button-sm"
        disabled={busy}
        onClick={() => void run(archived ? "restore" : "archive")}
      >
        {archived ? t(msg("Restore")) : t(msg("Archive"))}
      </button>
      <button
        type="button"
        className="vm-button vm-button-sm vm-button-danger-outline"
        disabled={busy}
        onClick={() => setConfirmErase(true)}
      >
        {t(msg("Erase"))}
      </button>
      <ConfirmDialog
        open={confirmErase}
        busy={busy}
        title={t(msg("Erase this memory?"))}
        description={t(
          msg(
            "Its text is removed from this computer's memory and its history. Archive it instead if you might want it back.",
          ),
        )}
        confirmLabel={t(msg("Erase"))}
        cancelLabel={t(msg("Cancel"))}
        onConfirm={() => void run("erase")}
        onClose={() => setConfirmErase(false)}
      />
    </div>
  );
}

function InspectorFacts({ detail }: { readonly detail: MemoryDetail }) {
  const { t } = useApp();
  const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
  const { memory } = detail;
  const reinforcements = memory.reinforcements;
  const from = dateFormat.format(memory.validFrom);
  const rows: ReadonlyArray<readonly [string, string]> = [
    [t(msg("Kind")), t(KIND_LABELS[memory.kind])],
    [t(msg("Applies to")), scopeLabel(memory.scope)],
    ...(memory.slot ? [[t(msg("Topic")), slotLabel(memory.slot)] as const] : []),
    [t(msg("Strength")), `${t(TIER_LABELS[memory.tier])} · ${Math.round(memory.weight * 100)}%`],
    [t(msg("Pinned")), memory.pinned ? t(msg("Yes")) : t(msg("No"))],
    [
      t(msg("Valid")),
      memory.validTo === null
        ? t(msg`Since ${{ from }}`)
        : `${from} – ${dateFormat.format(memory.validTo)}`,
    ],
    [
      t(msg("Reinforced")),
      t(
        msg`${plural(
          { count: reinforcements },
          {
            one: part`${{ count: reinforcements }} time`,
            other: part`${{ count: reinforcements }} times`,
          },
        )}`,
      ),
    ],
    [t(msg("Saved by")), memory.origin === "user" ? t(msg("You")) : t(msg("An agent"))],
  ];
  return (
    <div className="vm-stack-sm">
      <Sparkline series={detail.weightSeries} label={t(msg("Strength over time"))} />
      <dl className="vm-facts">
        {rows.map(([label, value]) => (
          <div key={label} className="vm-fact">
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function InspectorSources({ detail }: { readonly detail: MemoryDetail }) {
  const { t, onOpenThread } = useApp();
  const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "short", timeStyle: "short" });
  const sources = detail.episodes.filter(
    (episode) =>
      episode.threadId !== null || (episode.quote !== null && episode.quote !== detail.memory.text),
  );
  if (sources.length === 0) return null;
  return (
    <div className="vm-stack-sm">
      <h3 className="vm-subheading">{t(msg("Sources"))}</h3>
      <ul className="vm-sources">
        {sources.map((episode) => (
          <li key={episode.id}>
            <span className="vm-muted">
              {dateFormat.format(episode.at)}
              {episode.provider ? ` · ${episode.provider}` : ""}
            </span>
            {episode.quote && episode.quote !== detail.memory.text ? <q>{episode.quote}</q> : null}
            {episode.threadId !== null && onOpenThread !== undefined ? (
              <button
                type="button"
                className="vm-link"
                onClick={() => onOpenThread(episode.threadId!)}
              >
                {t(msg("Open thread"))}
              </button>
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
  readonly onSelect: Select;
}) {
  const { t } = useApp();
  const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
  const others = detail.history.filter((entry) => entry.id !== detail.memory.id);
  if (others.length === 0) return null;
  return (
    <div className="vm-stack-sm">
      <h3 className="vm-subheading">{t(msg("History"))}</h3>
      <ul className="vm-plain-list">
        {others.map((entry) => (
          <li key={entry.id}>
            <button
              type="button"
              className="vm-history-entry"
              data-inactive={entry.state !== "active" || undefined}
              onClick={() => onSelect({ kind: "memory", id: entry.id })}
            >
              <span className="vm-history-text">{entry.text}</span>
              <span className="vm-muted">{dateFormat.format(entry.validFrom)}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
