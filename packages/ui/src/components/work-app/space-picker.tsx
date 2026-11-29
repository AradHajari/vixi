"use client";
// The Spaces a teammate may read: a checkbox list shared by the create wizard and the teammate's Spaces tab.
// A teammate never reads more than its owner, so Spaces the owner can't open are shown but disabled.
import type { Space } from "@hermes/client";
import { cx } from "../ui";
import { assignableSpaces } from "./work-data";
import { useT } from "../i18n/provider";

export function SpacePicker({ spaces, selected, onChange, ownerCan, refused, onUnrefuse }: {
  spaces: Space[];
  selected: string[];
  onChange: (ids: string[]) => void;
  /** Whether the teammate's owner can read this Space. */
  ownerCan: (id: string) => boolean;
  /** Spaces the server refused (403 details.spaceIds). */
  refused: string[];
  onUnrefuse: (id: string) => void;
}) {
  const t = useT("app.work.teammates.new");
  return (
    <ul className="group">
      {assignableSpaces(spaces).map((s) => {
        const off = !ownerCan(s.id);
        return (
          <li key={s.id}>
            <label className={cx("group-row !min-h-[52px]", off ? "cursor-not-allowed opacity-60" : "cursor-pointer")}>
              <input type="checkbox" className="size-4 accent-[var(--fill)]" checked={selected.includes(s.id)} disabled={off}
                onChange={(e) => { onUnrefuse(s.id); onChange(e.target.checked ? [...selected, s.id] : selected.filter((x) => x !== s.id)); }} />
              <span className="min-w-0 flex-1">
                <span className="group-title block">{s.name}</span>
                <span className="group-detail block truncate">{off ? t("spacesOwnerCant") : s.description}</span>
                {refused.includes(s.id) && <span className="mt-0.5 block text-fs-13 text-danger" role="alert">{t("spacesNoAccess")}</span>}
              </span>
            </label>
          </li>
        );
      })}
    </ul>
  );
}
