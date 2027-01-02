import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { isVixiMemoryError, type EnvironmentId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { T, useGT, Var } from "gt-react";
import { useState, type ReactNode } from "react";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import { vixiMemoryEnvironment, useVixiMemoryEnvironments } from "../../state/vixiMemory";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { AppRouteModal, AppRouteModalClose } from "../AppRouteModal";
import { CommandBlock } from "../CommandBlock";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { VixiMemoryWindow } from "./VixiMemoryWindow";

const INSTALL = "https://raw.githubusercontent.com/AradHajari/vixi-memory/main/install";

/** People should see all of what they are about to run. */
const WHOLE_COMMAND = "text-start [&>span]:wrap-anywhere [&>span]:whitespace-normal";

export function MemoryPage() {
  const gt = useGT();
  const title = gt({ context: "what agents remember about the user" })`Memory`;
  const environments = useVixiMemoryEnvironments();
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
          <MemoryMap
            key={shown.environmentId}
            environmentId={shown.environmentId}
            computer={shown.label}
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

function MemoryMap({
  environmentId,
  computer,
  windows,
}: {
  readonly environmentId: EnvironmentId;
  readonly computer: string;
  readonly windows: boolean;
}) {
  const install = windows ? `irm ${INSTALL}.ps1 | iex` : `curl -fsSL ${INSTALL}.sh | sh`;
  const [isBroken, setIsBroken] = useState(false);
  const page = useEnvironmentQuery(
    isBroken ? null : vixiMemoryEnvironment.page({ environmentId, input: {} }),
  );
  const help = isVixiMemoryError(page.failure) ? page.failure.help : null;
  const current = page.data?.installed ? page.data : null;
  /** The page in which the person typed something. It stays until they load another one. */
  const [typed, setTyped] = useState<typeof current>(null);
  const shown = typed ?? current;
  const [stoppedAt, setStoppedAt] = useState(0);
  const again = (
    <Button
      size="sm"
      variant="outline"
      disabled={page.isPending}
      onClick={() => (isBroken ? setIsBroken(false) : page.refresh())}
    >
      <T>Try again</T>
    </Button>
  );

  if (isBroken) {
    return (
      <Notice>
        <T>The window stopped.</T>
        {again}
      </Notice>
    );
  }
  if (shown !== null) {
    const isOutdated = current !== null && current.version !== shown.version;
    return (
      <>
        {current?.isNightbook ? (
          <UpdateNightbook environmentId={environmentId} computer={computer} command={install} />
        ) : null}
        {current?.hasOldNotes && !isOutdated ? (
          <OldNotes environmentId={environmentId} version={current.version} />
        ) : null}
        {isOutdated ? (
          <Bar
            action={
              <Button size="sm" onClick={() => setTyped(null)}>
                <T>Load the new window</T>
              </Button>
            }
          >
            <T>
              Vixi Memory was updated. If you typed something here that is not saved, copy it before
              you load the new window.
            </T>
          </Bar>
        ) : stoppedAt > page.dataUpdatedAt ? (
          <Bar
            action={
              // Asking for the page starts Vixi Memory, so once it was stopped only the person asks.
              // That it is stopped, and since when, the window says itself.
              <Button size="sm" disabled={page.isPending} onClick={page.refresh}>
                <T>Start</T>
              </Button>
            }
          >
            {page.error} {help}
          </Bar>
        ) : null}
        <VixiMemoryWindow
          // Another version has a page of its own, and begins anew.
          key={shown.version}
          environmentId={environmentId}
          version={shown.version}
          html={shown.html}
          onTyped={() => setTyped(shown)}
          onAnswer={() => setStoppedAt(0)}
          // The page goes on asking, so it notices by itself when Vixi Memory is back.
          onGone={(why) => {
            if (why === "stopped") setStoppedAt(Date.now());
            else if (!isOutdated) page.refresh();
          }}
          onBroken={() => {
            setTyped(null);
            setIsBroken(true);
          }}
        />
      </>
    );
  }
  if (page.error !== null) {
    return (
      <Notice>
        {page.error} {help}
        {again}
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
        Vixi Memory is an open-source memory, shared across your AI providers and devices. To
        install it, run this in a terminal on <Var>{computer}</Var>:
      </T>
      <CommandBlock className={`w-full ${WHOLE_COMMAND}`} command={install} />
      {again}
    </Notice>
  );
}

/** It goes on as it is, so the person hears of the new name once. */
function UpdateNightbook({
  environmentId,
  computer,
  command,
}: {
  readonly environmentId: EnvironmentId;
  readonly computer: string;
  readonly command: string;
}) {
  const [isSeen, setIsSeen] = useLocalStorage(
    `vixi:nightbook-update-seen:${environmentId}`,
    false,
    Schema.Boolean,
  );
  if (isSeen) return null;
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2 border-b px-5 py-2 text-sm">
      <p className="w-full">
        <T>
          Nightbook is now called Vixi Memory. To update it, run this in a terminal on{" "}
          <Var>{computer}</Var>, then restart your AI apps. It takes your memory over. Update your
          other computers too.
        </T>
      </p>
      <CommandBlock className={`min-w-64 flex-1 ${WHOLE_COMMAND}`} command={command} />
      <Button size="sm" variant="ghost" onClick={() => setIsSeen(true)}>
        <T>Not now</T>
      </Button>
    </div>
  );
}

/** Offered until the person answers, because the old notes stay where they are either way. */
function OldNotes({
  environmentId,
  version,
}: {
  readonly environmentId: EnvironmentId;
  readonly version: string;
}) {
  const [answered, setAnswered] = useLocalStorage(
    `vixi:old-notes-answered:${environmentId}`,
    false,
    Schema.Boolean,
  );
  const bring = useAtomCommand(vixiMemoryEnvironment.bringOldNotes, { reportFailure: false });
  const [isBringing, setIsBringing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (answered) return null;
  return (
    <Bar
      action={
        <>
          <Button
            size="sm"
            disabled={isBringing}
            onClick={async () => {
              setIsBringing(true);
              const result = await bring({ environmentId, input: { version } });
              setIsBringing(false);
              if (result._tag === "Success") setAnswered(true);
              else {
                const cause = squashAtomCommandFailure(result);
                setError(cause instanceof Error ? cause.message : String(cause));
              }
            }}
          >
            <T>Bring them over</T>
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setAnswered(true)}>
            <T>No, thanks</T>
          </Button>
        </>
      }
    >
      {error ?? (
        <T>
          There are notes from an older Vixi Memory in <code>~/.vixi-memory</code>. You can bring
          them over, and approve the right ones on the map.
        </T>
      )}
    </Bar>
  );
}

/** What there is to say above the window, and what the person can do about it. */
function Bar({ children, action }: { readonly children: ReactNode; readonly action: ReactNode }) {
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2 border-b px-5 py-2 text-sm">
      <p className="min-w-64 flex-1">{children}</p>
      {action}
    </div>
  );
}

function Notice({ children }: { readonly children: ReactNode }) {
  return (
    <div className="m-auto flex w-full max-w-lg flex-col items-center gap-4 p-6 text-center text-sm text-muted-foreground">
      {children}
    </div>
  );
}
