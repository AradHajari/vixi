import { cx } from "../../ui/cx";
import { useT } from "../../ui/i18n/provider";
import { PillLink } from "../marketing";

const LABELS = ["mac", "windows", "linux", "android", "ios"] as const;

/**
 * Names the visitor's own system. Every label is in the page and `html[data-os]`, set in <head>
 * before first paint, picks one, so the button never changes size after it shows.
 */
export function DownloadButton({
  size = "lg",
  className,
}: {
  size?: "md" | "lg";
  className?: string;
}) {
  const t = useT("downloadButton");
  return (
    <PillLink href="/download" size={size} className={cx("os-label", className)}>
      <span data-os-label="default">{t("default")}</span>
      {LABELS.map((os) => (
        <span key={os} data-os-label={os}>
          {t(os)}
        </span>
      ))}
    </PillLink>
  );
}
