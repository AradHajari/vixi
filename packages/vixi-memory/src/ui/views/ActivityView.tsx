import { msg } from "gt-i18n";

import { groupByDay, shortDeviceId } from "../format.ts";
import { useApp, useLoader } from "../hooks.ts";
import { opLabel } from "../labels.ts";

const LIMIT = 200;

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
  if (activity.error !== null) return <p className="vm-error">{activity.error}</p>;
  if (activity.data === undefined) return <p className="vm-empty">{t(msg("Loading…"))}</p>;
  if (activity.data.length === 0) return <p className="vm-empty">{t(msg("No activity yet."))}</p>;
  const dayFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "full" });
  const timeFormat = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });
  return (
    <div className="vm-scroll vm-activity-view">
      {groupByDay(activity.data).map((group) => (
        <section key={group.day} className="vm-stack-sm" aria-label={dayFormat.format(group.at)}>
          <h3 className="vm-subheading">{dayFormat.format(group.at)}</h3>
          <ul className="vm-plain-list">
            {group.entries.map((entry) => {
              const op = opLabel(entry.type);
              const content = (
                <>
                  <span className="vm-op-icon" aria-hidden>
                    {op.icon}
                  </span>
                  <span className="vm-activity-body">
                    <span className="vm-activity-title">
                      <strong>{t(op.label)}</strong>
                      {entry.summary ? <span className="vm-truncate"> {entry.summary}</span> : null}
                    </span>
                    <span className="vm-meta">
                      <span>{timeFormat.format(entry.at)}</span>
                      <span>
                        {entry.deviceId === deviceId
                          ? t(msg("This device"))
                          : shortDeviceId(entry.deviceId)}
                      </span>
                    </span>
                  </span>
                </>
              );
              const memoryId = entry.memoryId;
              return (
                <li key={entry.hlc}>
                  {memoryId === null ? (
                    <div className="vm-activity-row">{content}</div>
                  ) : (
                    <button
                      type="button"
                      className="vm-activity-row"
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
