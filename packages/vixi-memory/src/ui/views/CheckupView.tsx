import { msg, part, plural } from "gt-i18n";
import { useCallback, useEffect, useEffectEvent, useState } from "react";

import type { CheckupAction, CheckupCard } from "../../core/inbox.ts";
import type { MemoryClient } from "../client.ts";
import { MAX_MEMORY_TEXT, scopeLabel } from "../format.ts";
import { useApp, useLoader } from "../hooks.ts";
import { Tile } from "../icons.tsx";
import { CHECKUP_MARKS, CHECKUP_REASONS, KIND_LABELS } from "../labels.ts";
import type { MemoryMapFilters } from "../map/types.ts";
import { Key, PageHeading } from "../parts.tsx";

export interface Checkup {
  /** Null when this host has no checkup; undefined while the first load is running. */
  readonly cards: ReadonlyArray<CheckupCard> | undefined | null;
  readonly error: string | null;
  readonly canUndo: boolean;
  readonly busy: boolean;
  /** Undefined when the host can list cards but not act on them. */
  readonly resolve:
    | ((action: Exclude<CheckupAction, { type: "undo" }>) => Promise<void>)
    | undefined;
  readonly undo: () => Promise<void>;
}

/** The queue lives above the view, so the tab can count it and undo survives switching tabs. */
export function useCheckup(
  client: MemoryClient,
  revision: number,
  report: (error: unknown) => void,
): Checkup {
  const loaded = useLoader(() => client.checkup?.() ?? Promise.resolve(null), [client, revision]);
  // An action answers with the new queue; use it until the next load replaces it.
  const [answered, setAnswered] = useState<{
    readonly over: typeof loaded.data;
    readonly cards: ReadonlyArray<CheckupCard>;
  } | null>(null);
  const [undoTokens, setUndoTokens] = useState<ReadonlyArray<string>>([]);
  const [busy, setBusy] = useState(false);
  const { data } = loaded;

  const send = useCallback(
    async (action: CheckupAction) => {
      if (!client.resolveCheckup) return;
      setBusy(true);
      try {
        const { cards, undoToken } = await client.resolveCheckup(action);
        setAnswered({ over: data, cards });
        setUndoTokens((tokens) =>
          action.type === "undo"
            ? tokens.filter((token) => token !== action.undoToken)
            : undoToken === null
              ? tokens
              : [...tokens, undoToken],
        );
      } catch (error) {
        report(error);
      } finally {
        setBusy(false);
      }
    },
    [client, data, report],
  );
  const last = undoTokens.at(-1);
  return {
    cards: client.checkup
      ? answered !== null && answered.over === data
        ? answered.cards
        : data
      : null,
    error: loaded.error,
    canUndo: last !== undefined,
    busy,
    resolve: client.resolveCheckup ? send : undefined,
    undo: async () => {
      if (last !== undefined) await send({ type: "undo", undoToken: last });
    },
  };
}

const passes = (card: CheckupCard, { scopes, minWeight }: MemoryMapFilters) =>
  (scopes === null || scopes.has((card.type === "memory" ? card.memory : card.item).scope)) &&
  // Something found in a past chat has no strength yet.
  (card.type === "candidate" || card.memory.weight >= minWeight);

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || target.closest("input, textarea, select, dialog") !== null);

/** One short queue of memories that need the user's word, most urgent first. */
export function CheckupView({
  checkup,
  filters,
  onSelect,
}: {
  readonly checkup: Checkup;
  readonly filters: MemoryMapFilters;
  readonly onSelect: (memoryId: string) => void;
}) {
  const { t } = useApp();
  const { resolve, undo, busy, canUndo } = checkup;
  const cards = checkup.cards?.filter((card) => passes(card, filters));
  const [picked, setPicked] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ readonly id: string; readonly text: string } | null>(null);
  const active = cards?.find((card) => card.id === picked) ?? cards?.[0];

  const act = (type: "keep" | "forget" | "snooze") => {
    if (!active || !resolve || busy) return;
    const index = cards?.indexOf(active) ?? 0;
    // Stay in place: the card after this one is next.
    setPicked(cards?.[index + 1]?.id ?? null);
    setDraft(null);
    void resolve({ type, id: active.id });
  };
  const edit = () => {
    if (active && resolve) setDraft({ id: active.id, text: statementOf(active) });
  };
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.repeat || isTyping(event.target)) return;
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    const key = event.key.toLowerCase();
    if (step !== 0 && active && cards) {
      const next = cards[cards.indexOf(active) + step];
      if (next) setPicked(next.id);
    } else if (key === "k") act("keep");
    else if (key === "e") edit();
    else if (key === "f") act("forget");
    else if (key === "s") act("snooze");
    else if (key === "z") {
      if (!busy) void undo();
    } else return;
    event.preventDefault();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- document-level shortcuts, so they work without first focusing a card
  useEffect(() => {
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  if (checkup.error !== null) return <p className="vm-error vm-empty">{checkup.error}</p>;
  if (!cards) return <p className="vm-empty">{t(msg("Loading…"))}</p>;
  const count = cards.length;
  const lead =
    count > 0
      ? t(
          msg`${plural(
            { count },
            {
              one: part`${{ count }} memory needs your word`,
              other: part`${{ count }} memories need your word`,
            },
          )}`,
        )
      : checkup.cards?.length
        ? t(msg("Nothing here."))
        : t(msg("Nothing needs your attention."));
  return (
    <>
      <div className="vm-page vm-page-narrow">
        <PageHeading title={t(msg({ context: "memory view tab: review memories" })`Checkup`)}>
          <p className="vm-page-lead">{lead}</p>
        </PageHeading>
        <ul className="vm-checkup" aria-label={t(msg("Memories to review"))}>
          {cards.map((card) => (
            <li
              key={card.id}
              className="vm-card vm-checkup-card"
              data-active={card === active || undefined}
            >
              <CardBody
                card={card}
                onPick={() => {
                  setPicked(card.id);
                  if (card.type === "memory") onSelect(card.id);
                }}
              />
              {card !== active || !resolve ? null : draft?.id === card.id ? (
                <CardEditor
                  draft={draft.text}
                  busy={busy}
                  onChange={(text) => setDraft({ id: card.id, text })}
                  onCancel={() => setDraft(null)}
                  onSave={(statement) => {
                    setDraft(null);
                    void resolve({ type: "edit", id: card.id, statement });
                  }}
                />
              ) : (
                <div className="vm-actions">
                  <button
                    type="button"
                    className="vm-button vm-button-sm vm-button-primary"
                    disabled={busy}
                    onClick={() => act("keep")}
                  >
                    {t(msg({ context: "checkup answer: the memory is right" })`Keep`)}
                    <Key>K</Key>
                  </button>
                  <button
                    type="button"
                    className="vm-button vm-button-sm"
                    disabled={busy}
                    onClick={edit}
                  >
                    {t(msg("Edit"))}
                    <Key>E</Key>
                  </button>
                  <button
                    type="button"
                    className="vm-button vm-button-sm"
                    disabled={busy}
                    onClick={() => act("snooze")}
                  >
                    {t(msg("Snooze 30 days"))}
                    <Key>S</Key>
                  </button>
                  <button
                    type="button"
                    className="vm-button vm-button-sm vm-button-danger"
                    disabled={busy}
                    onClick={() => act("forget")}
                  >
                    {t(msg({ context: "checkup answer: archive the memory" })`Forget`)}
                    <Key>F</Key>
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      </div>
      {canUndo ? (
        <div className="vm-toast">
          <p className="vm-glass vm-pop" role="status">
            {t(msg("Reviewed"))}
            <button
              type="button"
              className="vm-button vm-button-sm"
              disabled={busy}
              onClick={() => void undo()}
            >
              {t(msg({ context: "take back the last checkup answer" })`Undo`)}
              <Key>Z</Key>
            </button>
          </p>
        </div>
      ) : null}
    </>
  );
}

const statementOf = (card: CheckupCard) =>
  card.type === "memory" ? card.memory.text : card.item.statement;

function CardBody({ card, onPick }: { readonly card: CheckupCard; readonly onPick: () => void }) {
  const { t } = useApp();
  const { kind, scope } = card.type === "memory" ? card.memory : card.item;
  const sessions = card.type === "candidate" ? card.item.sessions : 0;
  const quote = card.type === "candidate" ? card.item.quote : null;
  const mark =
    card.type === "memory"
      ? CHECKUP_MARKS[card.reason]
      : ({ icon: "spark", tone: "teal" } as const);
  return (
    <div className="vm-lead">
      <Tile icon={mark.icon} tone={mark.tone} />
      <div className="vm-checkup-body">
        <p className="vm-hint">
          {card.type === "memory"
            ? t(CHECKUP_REASONS[card.reason])
            : t(msg("Found in your past chats. Remember it?"))}
        </p>
        <button type="button" className="vm-checkup-pick" onClick={onPick}>
          {statementOf(card)}
        </button>
        {quote !== null && quote !== statementOf(card) ? (
          <q className="vm-checkup-quote">{quote}</q>
        ) : null}
        <span className="vm-chips">
          <span className="vm-badge">{t(KIND_LABELS[kind])}</span>
          <span className="vm-badge vm-truncate">{scopeLabel(scope)}</span>
          {card.type === "candidate" ? (
            <>
              <span className="vm-badge">{card.item.source}</span>
              <span className="vm-badge">
                {t(
                  msg`${plural(
                    { count: sessions },
                    {
                      one: part`${{ count: sessions }} chat`,
                      other: part`${{ count: sessions }} chats`,
                    },
                  )}`,
                )}
              </span>
            </>
          ) : null}
        </span>
      </div>
    </div>
  );
}

function CardEditor({
  draft,
  busy,
  onChange,
  onCancel,
  onSave,
}: {
  readonly draft: string;
  readonly busy: boolean;
  readonly onChange: (text: string) => void;
  readonly onCancel: () => void;
  readonly onSave: (statement: string) => void;
}) {
  const { t } = useApp();
  const statement = draft.trim();
  return (
    <form
      className="vm-stack-sm"
      onSubmit={(event) => {
        event.preventDefault();
        if (statement !== "") onSave(statement);
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        onCancel();
      }}
    >
      <textarea
        className="vm-textarea"
        value={draft}
        maxLength={MAX_MEMORY_TEXT}
        aria-label={t(msg("Corrected memory"))}
        autoFocus
        onChange={(event) => onChange(event.currentTarget.value)}
      />
      <div className="vm-row vm-row-end">
        <button type="button" className="vm-button" onClick={onCancel}>
          {t(msg("Cancel"))}
        </button>
        <button
          type="submit"
          className="vm-button vm-button-primary"
          disabled={busy || statement === ""}
        >
          {t(msg("Save"))}
        </button>
      </div>
    </form>
  );
}
