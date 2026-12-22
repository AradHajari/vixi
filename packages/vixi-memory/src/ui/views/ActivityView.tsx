import { msg } from "gt-i18n";

import { groupByDay, shortDeviceId } from "../format.ts";
import { useApp, useLoader } from "../hooks.ts";
import { Tile } from "../icons.tsx";
import { opLabel } from "../labels.ts";
import { PageHeading } from "../parts.tsx";

const LIMIT = 200;

const firstWord = (text: string) => text.split(" ", 1)[0];
/** The log writes summaries in English, so in English most already open with the label's verb. */
const sameVerb = (summary: string, label: string) => firstWord(summary) === firstWord(label);

export function ActivityView({
  deviceId,
  onSelect,
}: {
  /** This device, so its own entries read "This device" instead of an id. */
  readonly deviceId: string | null;
  readonly onSelect: (memoryId: string) => void;
}) {
  const { client, t, revision } = useApp();
  const activity = useLoader(() => client.activity(LIMIT), [client, revision]);
  if (activity.error !== null) return <p className="vm-empty vm-error">{activity.error}</p>;
  if (activity.data === undefined) return <p className="vm-empty">{t(msg("Loading…"))}</p>;
  if (activity.data.length === 0) return <p className="vm-empty">{t(msg("No activity yet."))}</p>;
  const dayFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "full" });
  const timeFormat = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });
  return (
    <div className="vm-page">
      <PageHeading title={t(msg({ context: "memory view tab" })`Activity`)} />
      {groupByDay(activity.data).map((group) => (
        <section key={group.day} className="vm-stack-sm" aria-label={dayFormat.format(group.at)}>
          <h3 className="vm-subheading">{dayFormat.format(group.at)}</h3>
          <ul className="vm-group">
            {group.entries.map((entry) => {
              const op = opLabel(entry.type);
              const content = (
                <>
                  <Tile icon={op.icon} tone={op.tone} />
                  <span className="vm-group-text">
                    <span className="vm-group-title vm-truncate">
                      {entry.summary || t(op.label)}
                    </span>
                    <span className="vm-group-detail vm-truncate">
                      {entry.summary && !sameVerb(entry.summary, t(op.label))
                        ? `${t(op.label)} · `
                        : ""}
                      {entry.deviceId === deviceId
                        ? t(msg("This device"))
                        : shortDeviceId(entry.deviceId)}
                    </span>
                  </span>
                  <span className="vm-group-detail vm-tabular">{timeFormat.format(entry.at)}</span>
                </>
              );
              const memoryId = entry.memoryId;
              return (
                <li key={entry.hlc}>
                  {memoryId === null ? (
                    <div className="vm-group-row">{content}</div>
                  ) : (
                    <button
                      type="button"
                      className="vm-group-row"
                      onClick={() => onSelect(memoryId)}
                    >
                      {content}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}
