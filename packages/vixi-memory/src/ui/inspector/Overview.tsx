import { msg } from "gt-i18n";
import { useState, type RefObject } from "react";

import type { MemoryKind } from "../../core/ops.ts";
import { MAX_MEMORY_TEXT } from "../format.ts";
import { useApp, useLoader } from "../hooks.ts";
import { KIND_LABELS } from "../labels.ts";

const KINDS = Object.keys(KIND_LABELS) as ReadonlyArray<MemoryKind>;

/** Shown when nothing is selected: add a memory, and see the primer agents start with. */
export function Overview({
  rememberRef,
}: {
  readonly rememberRef: RefObject<HTMLTextAreaElement | null>;
}) {
  return (
    <div className="vm-stack">
      <RememberForm inputRef={rememberRef} />
      <PrimerPreview />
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
      className="vm-stack-sm"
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
        <select
          className="vm-select"
          value={kind}
          aria-label={t(msg("Kind"))}
          onChange={(event) => setKind(event.currentTarget.value as MemoryKind | "auto")}
        >
          <option value="auto">{t(msg("Detect kind"))}</option>
          {KINDS.map((value) => (
            <option key={value} value={value}>
              {t(KIND_LABELS[value])}
            </option>
          ))}
        </select>
        <label className="vm-check">
          <input
            type="checkbox"
            checked={pin}
            onChange={(event) => setPin(event.currentTarget.checked)}
          />
          {t(msg("Pin"))}
        </label>
        <span className="vm-spacer" />
        <button
          type="submit"
          className="vm-button vm-button-primary"
          disabled={busy || statement.trim() === ""}
        >
          {t(msg("Remember"))}
        </button>
      </div>
    </form>
  );
}

function PrimerPreview() {
  const { client, t, revision } = useApp();
  const primer = useLoader(() => client.primer(), [client, revision]);
  const tokens = primer.data?.tokens ?? 0;
  return (
    <section className="vm-stack-sm" aria-label={t(msg("Primer preview"))}>
      <div className="vm-stack-xs">
        <h2 className="vm-heading">{t(msg("What agents see"))}</h2>
        <p className="vm-hint">
          {t(
            msg("Added to the first message of each agent session. Select a memory to inspect it."),
          )}
        </p>
      </div>
      {primer.error !== null ? (
        <p className="vm-error">{primer.error}</p>
      ) : primer.data && primer.data.ids.length > 0 ? (
        <>
          <pre className="vm-pre">{primer.data.text}</pre>
          <p className="vm-hint vm-tabular">{t(msg`About ${{ tokens }} tokens`)}</p>
        </>
      ) : primer.data ? (
        <p className="vm-muted">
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
