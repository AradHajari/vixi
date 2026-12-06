"use client";
/** Who may create an account on a self-hosted server (setup wizard and owner settings). */
import type { RegistrationMode } from "@hermes/protocol";
import { Icon } from "./app/icons";
import "./app/pages.css";
import { useT } from "./i18n/provider";

const MODES: ReadonlyArray<{ value: RegistrationMode; icon: string }> = [
  { value: "single-user", icon: "lock" }, { value: "invite-only", icon: "people" }, { value: "open", icon: "globe" },
];

export function JoinMode({ value, onChange, disabled }: { value: RegistrationMode | null; onChange: (m: RegistrationMode) => void; disabled?: boolean }) {
  const t = useT("app.selfHosted.join");
  return (
    <div role="radiogroup" aria-label={t("title")} className="group">
      {MODES.map((m) => (
        <button key={m.value} type="button" role="radio" aria-checked={value === m.value} disabled={disabled} className="group-row st-pick" data-testid={`join-${m.value}`} onClick={() => { if (value !== m.value) onChange(m.value); }}>
          <span aria-hidden className="tile"><Icon name={m.icon} className="" /></span>
          <span className="pg-row-text">
            <span className="group-title">{t(`${m.value}.title`)}</span>
            <span className="group-detail">{t(`${m.value}.hint`)}</span>
          </span>
          <Icon name="check" className="menu-check st-pick-mark" />
        </button>
      ))}
    </div>
  );
}
