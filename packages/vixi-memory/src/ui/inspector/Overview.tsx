import { msg, part, plural } from "gt-i18n";
import { useState, type RefObject } from "react";

import type { MemoryKind } from "../../core/ops.ts";
import type { MemoryStats } from "../../core/store.ts";
import { MAX_MEMORY_TEXT } from "../format.ts";
import { useApp, useLoader } from "../hooks.ts";
import { Icon, Tile } from "../icons.tsx";
import { KIND_LABELS } from "../labels.ts";
import { Select, Switch } from "../parts.tsx";
import { type PrimerLine, primerLines } from "../primerLines.ts";

const KINDS = Object.keys(KIND_LABELS) as ReadonlyArray<MemoryKind>;

/** Shown when nothing is selected: add a memory, see what is stored and what agents start with. */
export function Overview({
  rememberRef,
  stats,
  reviewCount,
  onReview,
  onSelectMemory,
}: {
  readonly rememberRef: RefObject<HTMLTextAreaElement | null>;
  readonly stats: MemoryStats | undefined;
  /** Memories waiting in Checkup; null when this host has no checkup. */
  readonly reviewCount: number | null;
  readonly onReview: () => void;
  readonly onSelectMemory: (id: string) => void;
}) {
  return (
    <div className="vm-stack">
      <RememberForm inputRef={rememberRef} />
      {stats ? <StatsGroup stats={stats} reviewCount={reviewCount} onReview={onReview} /> : null}
      <PrimerPreview onSelectMemory={onSelectMemory} />
    </div>
  );
}

function StatsGroup({
  stats,
  reviewCount,
  onReview,
}: {
  readonly stats: MemoryStats;
  readonly reviewCount: number | null;
  readonly onReview: () => void;
}) {
  const { t } = useApp();
  const active = stats.byState.active;
  const count = reviewCount ?? 0;
  return (
    <div className="vm-group">
      <div className="vm-group-row">
        <Tile icon="spark" />
        <span className="vm-group-text">
          <span className="vm-group-title vm-tabular">
            {t(
              msg`${plural(
                { count: active },
                {
                  one: part`${{ count: active }} active memory`,
                  other: part`${{ count: active }} active memories`,
                },
              )}`,
            )}
          </span>
          <span className="vm-group-detail vm-tabular">
            {t(msg`${{ entities: stats.entities }} entities · ${{ ops: stats.ops }} ops`)}
          </span>
        </span>
      </div>
      {reviewCount === null ? null : (
        <button type="button" className="vm-group-row" onClick={onReview}>
          <Tile
            icon={count === 0 ? "check" : "question"}
            tone={count === 0 ? "success" : "warning"}
          />
          <span className="vm-group-text">
            <span className="vm-group-title vm-tabular">
              {count === 0
                ? t(msg("Nothing needs your attention."))
                : t(
                    msg`${plural(
                      { count },
                      {
                        one: part`${{ count }} memory needs your word`,
                        other: part`${{ count }} memories need your word`,
                      },
                    )}`,
                  )}
            </span>
          </span>
          <span className="vm-row-chevron">
            <Icon name="chevron" />
          </span>
        </button>
      )}
    </div>
  );
}

function RememberForm({ inputRef }: { readonly inputRef: RefObject<HTMLTextAreaElement | null> }) {
  const { client, t, refresh, report } = useApp();
  const [statement, setStatement] = useState("");
  const [kind, setKind] = useState<MemoryKind | "auto">("auto");
  const [pin, setPin] = useState(false);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    const trimmed = statement.trim();
    if (trimmed === "" || busy) return;
    setBusy(true);
    try {
      await client.remember({ statement: trimmed, ...(kind === "auto" ? {} : { kind }), pin });
      setStatement("");
      setPin(false);
      refresh();
    } catch (error) {
      report(error);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="vm-card vm-stack-md"
      aria-label={t(msg("Remember something"))}
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <textarea
        ref={inputRef}
        className="vm-textarea"
        rows={2}
        value={statement}
        maxLength={MAX_MEMORY_TEXT}
        onChange={(event) => setStatement(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) void submit();
        }}
        placeholder={t(msg('Remember something, e.g. "I prefer pnpm"'))}
        aria-label={t(msg("New memory"))}
      />
      <div className="vm-row">
        <Select
          value={kind}
          label={t(msg("Kind"))}
          onChange={(value) => setKind(value as MemoryKind | "auto")}
        >
          <option value="auto">{t(msg("Detect kind"))}</option>
          {KINDS.map((value) => (
            <option key={value} value={value}>
              {t(KIND_LABELS[value])}
            </option>
          ))}
        </Select>
        <label className="vm-check">
          {t(msg("Pin"))}
          <Switch checked={pin} onChange={setPin} />
        </label>
        <button
          type="submit"
          className="vm-button vm-button-primary vm-push-end"
          disabled={busy || statement.trim() === ""}
        >
          {t(msg("Remember"))}
        </button>
      </div>
    </form>
  );
}

function PrimerPreview({ onSelectMemory }: { readonly onSelectMemory: (id: string) => void }) {
  const { client, t, revision } = useApp();
  const primer = useLoader(() => client.primer(), [client, revision]);
  const tokens = primer.data?.tokens ?? 0;
  const lines = primer.data ? primerLines(primer.data) : null;
  return (
    <section className="vm-stack-sm" aria-label={t(msg("Primer preview"))}>
      <div className="vm-section-heading">
        <div className="vm-row">
          <h2 className="vm-heading">{t(msg("What agents see"))}</h2>
          <span className="vm-spacer" />
          {primer.data && primer.data.ids.length > 0 ? (
            <CopyButton text={primer.data.text} />
          ) : null}
        </div>
        <p className="vm-hint">
          {t(
            msg("Added to the first message of each agent session. Select a memory to inspect it."),
          )}
        </p>
      </div>
      {primer.error !== null ? (
        <p className="vm-notice" data-tone="danger">
          {primer.error}
        </p>
      ) : primer.data && primer.data.ids.length > 0 ? (
        <>
          {lines === null ? (
            <pre className="vm-pre">{primer.data.text}</pre>
          ) : (
            <ul className="vm-group">
              {lines.map((line) => (
                <PrimerRow key={line.id} line={line} onSelect={() => onSelectMemory(line.id)} />
              ))}
            </ul>
          )}
          <p className="vm-hint vm-tabular vm-section-heading">
            {t(msg`About ${{ tokens }} tokens`)}
          </p>
        </>
      ) : primer.data ? (
        <p className="vm-card vm-muted">
          {t(
            msg(
              "Nothing strong enough to include yet. Pinned memories and ones reinforced often show up here.",
            ),
          )}
        </p>
      ) : null}
    </section>
  );
}

function PrimerRow({
  line,
  onSelect,
}: {
  readonly line: PrimerLine;
  readonly onSelect: () => void;
}) {
  return (
    <li>
      <button type="button" className="vm-primer-row" onClick={onSelect}>
        <span className="vm-tag" data-tag={line.tag}>
          {line.tag}
        </span>
        <span>{line.text}</span>
      </button>
    </li>
  );
}

/** Copies the primer exactly as agents receive it. */
function CopyButton({ text }: { readonly text: string }) {
  const { t, report } = useApp();
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="vm-button vm-button-sm vm-button-ghost"
      onClick={() => {
        navigator.clipboard.writeText(text).then(() => setCopied(true), report);
      }}
      onBlur={() => setCopied(false)}
      onPointerLeave={() => setCopied(false)}
    >
      <Icon name={copied ? "check" : "copy"} />
      {copied ? t(msg("Copied")) : t(msg("Copy"))}
    </button>
  );
}
