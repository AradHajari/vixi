import { msg } from "gt-i18n";
import { useState } from "react";

import type { GraphSnapshot } from "../../core/graph.ts";
import type { ExplainCandidate, RecallResult, SeedSource } from "../../core/retrieval.ts";
import { useApp } from "../hooks.ts";
import { EXCLUSION_LABELS, SEED_SOURCE_LABELS, WHY_NOT_LABELS } from "../labels.ts";
import { scoreSegments } from "../scores.ts";

export interface RecallRun {
  readonly query: string;
  readonly budget: number;
  readonly result: RecallResult;
  readonly iteration: number;
}

const DEFAULT_BUDGET = 600;
const MAX_EXCLUDED = 30;
const TOP_ACTIVATIONS = 8;
const SEGMENTS = ["bm25", "vector", "ppr", "weight"] as const;

export function RecallDock({
  run,
  graph,
  onRun,
  onSelectMemory,
}: {
  readonly run: RecallRun | null;
  readonly graph: GraphSnapshot | undefined;
  readonly onRun: (run: RecallRun | null) => void;
  readonly onSelectMemory: (id: string) => void;
}) {
  const { client, t, report } = useApp();
  const [query, setQuery] = useState("");
  const [budget, setBudget] = useState(DEFAULT_BUDGET);
  const [busy, setBusy] = useState(false);

  const explain = async (input: { query: string; budget: number; whyNot?: string }) => {
    setBusy(true);
    try {
      const result = await client.explain(input);
      onRun({
        query: input.query,
        budget: input.budget,
        result,
        iteration: Math.max(0, result.iterations.length - 1),
      });
    } catch (error) {
      report(error);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="vm-recall">
      {run !== null ? (
        <RecallResults
          run={run}
          graph={graph}
          busy={busy}
          onIteration={(iteration) => onRun({ ...run, iteration })}
          onWhyNot={(whyNot) => void explain({ query: run.query, budget: run.budget, whyNot })}
          onClose={() => onRun(null)}
          onSelectMemory={onSelectMemory}
        />
      ) : null}
      <form
        className="vm-recall-bar"
        aria-label={t(msg("Simulate recall"))}
        onSubmit={(event) => {
          event.preventDefault();
          const trimmed = query.trim();
          if (trimmed !== "") void explain({ query: trimmed, budget });
        }}
      >
        <input
          className="vm-input vm-grow"
          type="search"
          value={query}
          placeholder={t(msg("What would an agent recall for…"))}
          aria-label={t(msg("Recall query"))}
          onChange={(event) => setQuery(event.currentTarget.value)}
        />
        <label className="vm-inline-field">
          <span>{t(msg("Budget"))}</span>
          <input
            className="vm-input vm-input-number"
            type="number"
            min={20}
            max={8000}
            step={20}
            value={budget}
            onChange={(event) =>
              setBudget(Math.max(20, Number(event.currentTarget.value) || DEFAULT_BUDGET))
            }
          />
          <span className="vm-muted">
            {t(msg({ context: "unit after a token budget number" })`tokens`)}
          </span>
        </label>
        <button
          type="submit"
          className="vm-button vm-button-primary"
          disabled={busy || query.trim() === ""}
        >
          {t(msg("Simulate recall"))}
        </button>
        <span className="vm-hint">{t(msg("Dry run · no changes"))}</span>
      </form>
    </div>
  );
}

function RecallResults({
  run,
  graph,
  busy,
  onIteration,
  onWhyNot,
  onClose,
  onSelectMemory,
}: {
  readonly run: RecallRun;
  readonly graph: GraphSnapshot | undefined;
  readonly busy: boolean;
  readonly onIteration: (iteration: number) => void;
  readonly onWhyNot: (whyNot: string) => void;
  readonly onClose: () => void;
  readonly onSelectMemory: (id: string) => void;
}) {
  const { t } = useApp();
  const [whyNot, setWhyNot] = useState("");
  const { result } = run;
  const included = new Set(result.included.map((candidate) => candidate.memory.id));
  const excluded = result.candidates.filter((candidate) => !included.has(candidate.memory.id));
  const used = result.budget.used;
  const limit = result.budget.limit;
  const steps = result.iterations.length;
  const step = run.iteration;
  const names = new Map<string, string>();
  for (const entity of graph?.entities ?? []) names.set(entity.id, entity.name);
  for (const memory of graph?.memories ?? []) names.set(memory.id, memory.text);
  for (const seed of result.seeds) names.set(seed.id, seed.label);
  const activations = (result.iterations[step] ?? []).slice(0, TOP_ACTIVATIONS);
  const topActivation = activations[0]?.a ?? 1;
  const queryText = result.query;

  return (
    <section className="vm-recall-results" aria-label={t(msg("Recall results"))}>
      <header className="vm-row">
        <h2 className="vm-heading vm-truncate">{t(msg`Recall for “${{ queryText }}”`)}</h2>
        <span className="vm-pill">{t(msg("Dry run · no changes"))}</span>
        <span className="vm-spacer" />
        <span className="vm-hint vm-tabular">
          {t(msg`${{ used }} of ${{ limit }} tokens used`)}
        </span>
        <button type="button" className="vm-button vm-button-sm" onClick={onClose}>
          {t(msg("Close"))}
        </button>
      </header>
      <div className="vm-recall-grid">
        <div className="vm-stack-sm">
          <h3 className="vm-subheading">{t(msg("Seeds"))}</h3>
          {result.seeds.length === 0 ? (
            <p className="vm-muted">{t(msg("Nothing matched the query directly."))}</p>
          ) : (
            <ul className="vm-plain-list vm-seeds">
              {result.seeds.map((seed) => (
                <li key={seed.id} className="vm-seed">
                  <span className="vm-seed-label">{seed.label}</span>
                  <span className="vm-seed-ranks">
                    {(Object.entries(seed.ranks) as Array<[SeedSource, number]>).map(
                      ([source, rank]) => (
                        <span key={source} className="vm-badge" data-source={source}>
                          {t(SEED_SOURCE_LABELS[source])} #{rank}
                        </span>
                      ),
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {steps > 0 ? (
            <div className="vm-stack-xs">
              <label className="vm-field">
                <span>
                  {t(msg`Spreading activation, step ${{ step }} of ${{ last: steps - 1 }}`)}
                </span>
                <input
                  type="range"
                  min={0}
                  max={steps - 1}
                  step={1}
                  value={step}
                  onChange={(event) => onIteration(Number(event.currentTarget.value))}
                />
              </label>
              <ul className="vm-plain-list">
                {activations.map((node) => (
                  <li key={node.id} className="vm-activation">
                    <span className="vm-truncate">{names.get(node.id) ?? node.id}</span>
                    <span className="vm-activation-bar" aria-hidden>
                      <span style={{ width: `${Math.round((node.a / topActivation) * 100)}%` }} />
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
        <div className="vm-stack-sm">
          <div className="vm-row">
            <h3 className="vm-subheading">{t(msg("Candidates"))}</h3>
            <span className="vm-spacer" />
            <ScoreLegend />
          </div>
          <ol className="vm-plain-list vm-candidates">
            {result.included.map((candidate) => (
              <CandidateRow
                key={candidate.memory.id}
                candidate={candidate}
                onSelect={onSelectMemory}
              />
            ))}
            <li className="vm-cutoff" role="separator">
              <span>{t(msg`Token budget: ${{ used }} / ${{ limit }}`)}</span>
            </li>
            {excluded.slice(0, MAX_EXCLUDED).map((candidate) => (
              <CandidateRow
                key={candidate.memory.id}
                candidate={candidate}
                onSelect={onSelectMemory}
              />
            ))}
          </ol>
          {result.candidates.length > 0 && !usedVectors(result) ? <VectorNote /> : null}
          <form
            className="vm-row"
            onSubmit={(event) => {
              event.preventDefault();
              if (whyNot.trim() !== "") onWhyNot(whyNot.trim());
            }}
          >
            <input
              className="vm-input vm-grow"
              value={whyNot}
              placeholder={t(msg("Why not… (memory text or id)"))}
              aria-label={t(msg("Why was this memory not recalled?"))}
              onChange={(event) => setWhyNot(event.currentTarget.value)}
            />
            <button type="submit" className="vm-button" disabled={busy || whyNot.trim() === ""}>
              {t(msg("Explain"))}
            </button>
          </form>
          {result.whyNot !== null ? (
            <div className="vm-why-not" role="status">
              <strong>{t(WHY_NOT_LABELS[result.whyNot.reason])}</strong>
              <span>{result.whyNot.detail}</span>
            </div>
          ) : null}
        </div>
      </div>
    </section>
  );
}

/** A vector search ranks its nearest memories however far they are, so no rank means no search. */
export const usedVectors = (result: Pick<RecallResult, "seeds" | "candidates">) =>
  result.seeds.some((seed) => seed.ranks.vector !== undefined) ||
  result.candidates.some((candidate) => candidate.scores.vectorRank !== null);

function VectorNote() {
  const { t } = useApp();
  const [open, setOpen] = useState(false);
  return (
    <div className="vm-stack-xs vm-hint">
      <p>
        {t(msg("Vector model not installed"))}
        <span aria-hidden> · </span>
        <button
          type="button"
          className="vm-link"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          {t(msg({ context: "show how to turn on vector search" })`Enable`)}
        </button>
      </p>
      {open ? (
        <>
          <p>
            {t(
              msg(
                "Recall is matching words only. To also match by meaning, run this memory command on the computer that stores your memories:",
              ),
            )}
          </p>
          <code className="vm-code">doctor --download-model</code>
        </>
      ) : null}
    </div>
  );
}

function ScoreLegend() {
  const { t } = useApp();
  const labels = scoreLabels(t);
  return (
    <span className="vm-legend" aria-hidden>
      {[...SEGMENTS, "scope" as const].map((segment) => (
        <span key={segment} className="vm-legend-item">
          <span className="vm-segment-swatch" data-segment={segment} />
          {labels[segment]}
        </span>
      ))}
    </span>
  );
}

const scoreLabels = (t: ReturnType<typeof useApp>["t"]) => ({
  bm25: t(msg({ context: "recall score part: keyword match" })`BM25`),
  vector: t(msg({ context: "recall score part: embedding similarity" })`Vector`),
  ppr: t(msg({ context: "recall score part: graph spreading activation" })`PPR`),
  weight: t(msg({ context: "recall score part: memory strength" })`Weight`),
  scope: t(msg({ context: "recall score part: lost to scope" })`Scope`),
});

function CandidateRow({
  candidate,
  onSelect,
}: {
  readonly candidate: ExplainCandidate;
  readonly onSelect: (id: string) => void;
}) {
  const { t } = useApp();
  const segments = scoreSegments(candidate.scores);
  const labels = scoreLabels(t);
  const summary = [...SEGMENTS, "scope" as const]
    .map(
      (segment) =>
        `${labels[segment]} ${(segment === "scope" ? segments.scopeLoss : segments[segment]).toFixed(2)}`,
    )
    .join(", ");
  return (
    <li className="vm-candidate" data-included={candidate.included || undefined}>
      <button
        type="button"
        className="vm-candidate-text"
        onClick={() => onSelect(candidate.memory.id)}
      >
        {candidate.line}
      </button>
      <span className="vm-score" role="img" aria-label={summary}>
        {SEGMENTS.map((segment) => (
          <span
            key={segment}
            data-segment={segment}
            style={{ width: `${segments[segment] * 100}%` }}
          />
        ))}
        <span data-segment="scope" style={{ width: `${segments.scopeLoss * 100}%` }} />
      </span>
      <span className="vm-meta vm-tabular">
        <span>{candidate.scores.final.toFixed(2)}</span>
        <span>{t(msg`${{ tokens: candidate.tokens }} tok`)}</span>
        {candidate.reason !== null ? (
          <span className="vm-badge">{t(EXCLUSION_LABELS[candidate.reason])}</span>
        ) : null}
      </span>
    </li>
  );
}
