import { VixiLogo } from "../../ui/brand/logo";
import { cx } from "../../ui/cx";
import { useT } from "../../ui/i18n/provider";
import { Link } from "../../ui/link";

export function SiteLogo({ className, size = 20 }: { className?: string; size?: number }) {
  const t = useT("header");
  return (
    <Link
      href="/"
      className={cx("hit inline-flex min-h-11 items-center rounded-md", className)}
      aria-label={t("home")}
    >
      <VixiLogo size={size} />
    </Link>
  );
}
