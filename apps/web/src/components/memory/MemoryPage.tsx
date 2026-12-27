import { isNightbookError, type EnvironmentId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { useState, type ReactNode } from "react";

import { nightbookEnvironment, useNightbookEnvironments } from "../../state/nightbook";
import { useEnvironmentQuery } from "../../state/query";
import { AppRouteModal, AppRouteModalClose } from "../AppRouteModal";
import { CommandBlock } from "../CommandBlock";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { NightbookWindow } from "./NightbookWindow";

const INSTALL = "https://raw.githubusercontent.com/AradHajari/nightbook/main/install";

export function MemoryPage() {
  const gt = useGT();
  const title = gt({ context: "what agents remember about the user" })`Memory`;
  const environments = useNightbookEnvironments();
  const [chosenId, setChosenId] = useState<EnvironmentId | null>(null);
  const shown =
    environments.find(({ environmentId }) => environmentId === chosenId) ?? environments[0];

  return (
    <AppRouteModal label={title}>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="flex min-h-12 shrink-0 items-center gap-1 border-b ps-5 pe-2">
          <h1 className="me-auto truncate font-medium text-base sm:text-sm">{title}</h1>
          {shown && environments.length > 1 ? (
            <Select
              value={shown.environmentId}
              onValueChange={(value) => setChosenId(value)}
              items={environments.map(({ environmentId, label }) => ({
                value: environmentId,
                label,
              }))}
            >
              <SelectTrigger size="sm" variant="ghost" aria-label={gt`Computer`}>
                <SelectValue />
              </SelectTrigger>
              <SelectPopup>
                {environments.map(({ environmentId, label }) => (
                  <SelectItem key={environmentId} value={environmentId}>
                    {label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : null}
          <AppRouteModalClose />
        </header>
        {shown ? (
          <Nightbook
            key={shown.environmentId}
            environmentId={shown.environmentId}
            windows={shown.serverConfig?.environment.platform.os === "windows"}
          />
        ) : (
          <Notice>
            <T>Connect to a computer whose settings you may change to see its memory.</T>
          </Notice>
        )}
      </div>
    </AppRouteModal>
  );
}

function Nightbook({
  environmentId,
  windows,
}: {
  readonly environmentId: EnvironmentId;
  readonly windows: boolean;
}) {
  const [ended, setEnded] = useState<"stopped" | "broken" | null>(null);
  // Asking for the page starts Nightbook, so once it was stopped only the person asks again.
  const page = useEnvironmentQuery(
    ended === null ? nightbookEnvironment.page({ environmentId, input: {} }) : null,
  );
  const again = (label: ReactNode) => (
    <Button
      size="sm"
      variant="outline"
      disabled={page.isPending}
      onClick={() => (ended === null ? page.refresh() : setEnded(null))}
    >
      {label}
    </Button>
  );

  if (ended !== null) {
    return (
      <Notice>
        {ended === "stopped" ? <T>Nightbook is stopped.</T> : <T>The window stopped.</T>}
        {again(ended === "stopped" ? <T>Start</T> : <T>Try again</T>)}
      </Notice>
    );
  }
  if (page.data?.installed) {
    return <NightbookWindow environmentId={environmentId} html={page.data.html} onEnd={setEnded} />;
  }
  if (page.error !== null) {
    const help = isNightbookError(page.failure) ? page.failure.help : null;
    return (
      <Notice>
        {page.error} {help}
        {again(<T>Try again</T>)}
      </Notice>
    );
  }
  if (page.data === null) {
    return (
      <Notice>
        <Spinner />
      </Notice>
    );
  }
  return (
    <Notice>
      <T>
        Nightbook gives all your agents one memory, and it is not installed on this computer yet.
      </T>
      <CommandBlock
        // People should see all of what they are about to run.
        className="w-full text-start [&>span]:wrap-anywhere [&>span]:whitespace-normal"
        command={windows ? `irm ${INSTALL}.ps1 | iex` : `curl -fsSL ${INSTALL}.sh | sh`}
      />
      {again(<T>Try again</T>)}
    </Notice>
  );
}

function Notice({ children }: { readonly children: ReactNode }) {
  return (
    <div className="m-auto flex w-full max-w-lg flex-col items-center gap-4 p-6 text-center text-sm text-muted-foreground">
      {children}
    </div>
  );
}
