import { useSyncExternalStore } from "react";

import { cx } from "./cx";
import { useT } from "./i18n/provider";
import { applyTheme, currentTheme, subscribeToTheme } from "./theme";

export function ThemeToggle({ className }: { className?: string }) {
  const t = useT("common.theme");
  const theme = useSyncExternalStore(subscribeToTheme, currentTheme, () => "light" as const);
  const label = theme === "light" ? t("toDark") : t("toLight");
  return (
    <button
      type="button"
      className={cx("icon-btn icon-btn-lg theme-toggle", className)}
      aria-label={label}
      onClick={() => applyTheme(theme === "light" ? "dark" : "light")}
    >
      <svg
        viewBox="0 0 24 24"
        data-on={theme === "light"}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
      >
        <path d="M20.5 13.4A8.5 8.5 0 1 1 10.6 3.5a6.6 6.6 0 0 0 9.9 9.9z" />
      </svg>
      <svg
        viewBox="0 0 24 24"
        data-on={theme === "dark"}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        aria-hidden
      >
        <circle cx="12" cy="12" r="4" />
        <path d="M12 2.5v1.8M12 19.7v1.8M5.3 5.3l1.3 1.3M17.4 17.4l1.3 1.3M2.5 12h1.8M19.7 12h1.8M5.3 18.7l1.3-1.3M17.4 6.6l1.3-1.3" />
      </svg>
    </button>
  );
}
