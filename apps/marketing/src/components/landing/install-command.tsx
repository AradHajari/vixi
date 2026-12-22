import { useT } from "../../ui/i18n/provider";

const INSTALL_COMMAND = "curl -fsSL https://tavix.dev/install.sh | sh";
const INSTALL_COMMAND_WINDOWS = "irm https://tavix.dev/install.ps1 | iex";

function InstallCommand({
  label,
  command,
  copyLabel,
}: {
  label: string;
  command: string;
  copyLabel: string;
}) {
  const t = useT("common");
  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 pt-4">
        <p className="text-[14px]">{label}</p>
        <button
          type="button"
          data-copy={command}
          data-copied={t("copied")}
          aria-label={copyLabel}
          className="min-h-11 rounded-full bg-white/10 px-4 text-[14px] font-medium text-[#E6E6EB] transition-colors hover:bg-white/20"
        >
          <span data-copy-label aria-live="polite">
            {t("copy")}
          </span>
        </button>
      </div>
      <pre
        tabIndex={0}
        aria-label={label}
        className="overflow-x-auto p-5 font-mono text-[13.5px] leading-[1.7]"
      >
        <code>{command}</code>
      </pre>
    </div>
  );
}

/** The two install commands, one above the other on a dark panel. */
export function Commands() {
  const t = useT("landing.openSource");
  return (
    <div className="divide-y divide-white/10 overflow-hidden rounded-[24px] bg-[#0B0B10] text-[#E6E6EB] ring-1 ring-white/10">
      <InstallCommand label={t("command")} command={INSTALL_COMMAND} copyLabel={t("copy")} />
      <InstallCommand
        label={t("windows")}
        command={INSTALL_COMMAND_WINDOWS}
        copyLabel={t("copy")}
      />
    </div>
  );
}
