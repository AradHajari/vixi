import { msg, part, plural } from "gt-i18n";
import { useId, useState } from "react";

import type { GraphEntity, GraphSnapshot } from "../../core/graph.ts";
import { SELF_ENTITY_ID } from "../../core/schema.ts";
import { useApp } from "../hooks.ts";
import { Tile } from "../icons.tsx";
import { TIER_LABELS } from "../labels.ts";
import type { MemoryMapSelection } from "../map/types.ts";
import { WeightBar } from "../parts.tsx";

type Select = (selection: MemoryMapSelection) => void;

const MAX_LISTED = 50;

/** Distinct option labels for the entity combobox; duplicate names get their type, then id. */
const entityOptions = (entities: ReadonlyArray<GraphEntity>, exclude: string) => {
  const counts = new Map<string, number>();
  for (const entity of entities) counts.set(entity.name, (counts.get(entity.name) ?? 0) + 1);
  const byLabel = new Map<string, string>();
  for (const entity of entities) {
    if (entity.id === exclude) continue;
    let label =
      (counts.get(entity.name) ?? 0) > 1 ? `${entity.name} (${entity.etype})` : entity.name;
    if (byLabel.has(label)) label = `${label} · ${entity.id.slice(-6)}`;
    byLabel.set(label, entity.id);
  }
  return byLabel;
};

export function EntityCard({
  graph,
  id,
  onSelect,
}: {
  readonly graph: GraphSnapshot;
  readonly id: string;
  readonly onSelect: Select;
}) {
  const { t } = useApp();
  const entity = graph.entities.find((candidate) => candidate.id === id);
  if (entity === undefined)
    return <p className="vm-muted">{t(msg("This entity no longer exists."))}</p>;
  const names = new Map(graph.entities.map((candidate) => [candidate.id, candidate.name]));
  const memories = graph.memories
    .filter((memory) => memory.state === "active" && memory.entityIds.includes(id))
    .toSorted((a, b) => b.weight - a.weight);
  const links = graph.links.filter((link) => link.from === id || link.to === id);
  const count = memories.length;
  return (
    <section className="vm-stack" aria-label={t(msg("Entity details"))}>
      <div className="vm-card vm-lead">
        <Tile icon={id === SELF_ENTITY_ID ? "user" : "entity"} tone="teal" />
        <div className="vm-group-text">
          <h2 className="vm-inspector-title">{entity.name}</h2>
          <p className="vm-group-detail">{entity.etype}</p>
        </div>
      </div>
      <div className="vm-stack-sm">
        <h3 className="vm-subheading">
          {t(
            msg`${plural(
              { count },
              { one: part`${{ count }} memory`, other: part`${{ count }} memories` },
            )}`,
          )}
        </h3>
        {count === 0 ? (
          <p className="vm-card vm-muted">{t(msg("No active memories mention this yet."))}</p>
        ) : (
          <ul className="vm-group">
            {memories.slice(0, MAX_LISTED).map((memory) => (
              <li key={memory.id}>
                <button
                  type="button"
                  className="vm-card-row"
                  onClick={() => onSelect({ kind: "memory", id: memory.id })}
                >
                  <span>{memory.text}</span>
                  <span className="vm-meta">
                    <WeightBar weight={memory.weight} />
                    {t(TIER_LABELS[memory.tier])}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {links.length > 0 ? (
        <div className="vm-stack-sm">
          <h3 className="vm-subheading">{t(msg("Connections"))}</h3>
          <ul className="vm-group">
            {links.slice(0, MAX_LISTED).map((link) => {
              const other = link.from === id ? link.to : link.from;
              return (
                <li key={link.id}>
                  <button
                    type="button"
                    className="vm-card-row"
                    onClick={() => onSelect({ kind: "link", id: link.id })}
                  >
                    <span>
                      {link.from === id ? "→ " : "← "}
                      {names.get(other) ?? other}
                    </span>
                    <span className="vm-meta">{link.predicate ?? link.type}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
      <ConnectForm graph={graph} entity={entity} />
    </section>
  );
}

function ConnectForm({
  graph,
  entity,
}: {
  readonly graph: GraphSnapshot;
  readonly entity: GraphEntity;
}) {
  const { client, t, refresh, report } = useApp();
  const listId = useId();
  const [target, setTarget] = useState("");
  const [predicate, setPredicate] = useState("");
  const [busy, setBusy] = useState(false);
  const options = entityOptions(graph.entities, entity.id);
  const targetId = options.get(target.trim());
  const canSubmit = targetId !== undefined && predicate.trim() !== "" && !busy;
  return (
    <form
      className="vm-card vm-stack-md"
      onSubmit={(event) => {
        event.preventDefault();
        if (!canSubmit) return;
        setBusy(true);
        client
          .connect({ from: entity.id, to: targetId, predicate: predicate.trim() })
          .then(() => {
            setTarget("");
            setPredicate("");
            refresh();
          }, report)
          .finally(() => setBusy(false));
      }}
    >
      <h3 className="vm-heading">{t(msg("Connect to…"))}</h3>
      <label className="vm-field">
        <span>{t(msg("Entity"))}</span>
        <input
          className="vm-input"
          role="combobox"
          list={listId}
          value={target}
          autoComplete="off"
          placeholder={t(msg("Search entities"))}
          aria-invalid={target.trim() !== "" && targetId === undefined}
          onChange={(event) => setTarget(event.currentTarget.value)}
        />
        <datalist id={listId}>
          {[...options.keys()].map((label) => (
            <option key={label} value={label} />
          ))}
        </datalist>
      </label>
      <label className="vm-field">
        <span>{t(msg("Relationship"))}</span>
        <input
          className="vm-input"
          value={predicate}
          placeholder={t(msg("e.g. uses, works on, depends on"))}
          onChange={(event) => setPredicate(event.currentTarget.value)}
        />
      </label>
      <div className="vm-row vm-row-end">
        <button type="submit" className="vm-button vm-button-primary" disabled={!canSubmit}>
          {t(msg("Connect"))}
        </button>
      </div>
    </form>
  );
}

export function LinkCard({
  graph,
  id,
  onSelect,
}: {
  readonly graph: GraphSnapshot;
  readonly id: string;
  readonly onSelect: Select;
}) {
  const { t } = useApp();
  const link = graph.links.find((candidate) => candidate.id === id);
  if (link === undefined)
    return <p className="vm-muted">{t(msg("This connection no longer exists."))}</p>;
  const name = (entityId: string) =>
    graph.entities.find((entity) => entity.id === entityId)?.name ?? entityId;
  return (
    <section className="vm-stack" aria-label={t(msg("Connection details"))}>
      <div className="vm-card vm-link-ends">
        <button
          type="button"
          className="vm-chip"
          onClick={() => onSelect({ kind: "entity", id: link.from })}
        >
          {name(link.from)}
        </button>
        <span className="vm-muted">{link.predicate ?? link.type} →</span>
        <button
          type="button"
          className="vm-chip"
          onClick={() => onSelect({ kind: "entity", id: link.to })}
        >
          {name(link.to)}
        </button>
      </div>
      <dl className="vm-card vm-facts">
        <div className="vm-fact">
          <dt>{t(msg("Type"))}</dt>
          <dd>{link.type === "ASSOC" ? t(msg("Learned association")) : link.type}</dd>
        </div>
        <div className="vm-fact">
          <dt>{t(msg("Strength"))}</dt>
          <dd className="vm-meta">
            <WeightBar weight={link.weight} />
            {link.weight.toFixed(2)}
          </dd>
        </div>
      </dl>
    </section>
  );
}
