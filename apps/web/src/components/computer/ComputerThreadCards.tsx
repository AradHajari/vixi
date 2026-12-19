import { useAtomValue } from "@effect/atom-react";
import type {
  ComputerConsentReason,
  ComputerConsentRequest,
  ComputerConsentScope,
  ScopedThreadRef,
} from "@t3tools/contracts";
import { msg, useGT, useMessages, type Msg } from "gt-react";
import { EyeIcon, EyeOffIcon, MonitorIcon, ShieldIcon } from "lucide-react";
import { useState } from "react";

import { computerEnvironment } from "../../state/computer";
import { useEnvironmentQuery, useEnvironmentQueryData } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { ComposerBanner } from "../chat/ComposerBanner";
import { Button } from "../ui/button";
import { ComputerSetupActions } from "./ComputerSetupActions";
import {
  computerSetupNeed,
  consentScopesForReason,
  formatComputerAppName,
  threadConsentRequests,
} from "./computer.logic";
import { ScreenTile } from "./ScreenTile";

const EMPTY_REQUESTS: ReadonlyArray<ComputerConsentRequest> = [];

const CONSENT_QUESTION = {
  control_app: (app: string) => msg`Allow the agent to control ${{ app }}?`,
  protected_app: (app: string) =>
    msg`${{ app }} holds sensitive data. Allow the agent to control it?`,
  clipboard: (app: string) => msg`Allow the agent to use the clipboard in ${{ app }}?`,
  recording: (app: string) => msg`Allow the agent to record ${{ app }}?`,
  kill_app: (app: string) => msg`Allow the agent to quit ${{ app }}?`,
  full_screen: () => msg("Allow the agent to see your whole screen?"),
} satisfies Record<ComputerConsentReason, (app: string) => string | Msg>;

const CONSENT_SCOPE_LABELS: Readonly<Record<ComputerConsentScope, string | Msg>> = {
  deny: msg({ context: "verb, refuse computer access" })`Deny`,
  always: msg({ context: "computer access scope" })`Always`,
  session: msg({ context: "computer access scope" })`This session`,
  once: msg({ context: "computer access scope" })`Allow once`,
};

interface WatchTarget {
  readonly computerId: string;
  readonly windowId: number;
  readonly appId: string;
}

/** Computer use above the composer: setup the agent is waiting on, access requests, the live window. */
export function ComputerThreadCards({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const { environmentId, threadId } = threadRef;
  const statusQuery = useEnvironmentQuery(computerEnvironment.status({ environmentId, input: {} }));
  const status = statusQuery.data;
  const allRequests =
    useEnvironmentQueryData(
      status?.enabled ? computerEnvironment.consent({ environmentId, input: {} }) : null,
    ) ?? EMPTY_REQUESTS;
  const pending = threadConsentRequests(allRequests, threadId);
  const [watchTarget, setWatchTarget] = useState<WatchTarget | null>(null);
  const [watching, setWatching] = useState(false);
  const setup = computerSetupNeed(status, pending, watchTarget !== null);
  if (status === null || !status.enabled) return null;

  return (
    <>
      {setup ? (
        <ComputerSetupCard setup={setup} threadRef={threadRef} onChanged={statusQuery.refresh} />
      ) : null}
      {pending.map((request) => (
        <ComputerConsentCard
          key={request.requestId}
          request={request}
          threadRef={threadRef}
          onAllowed={() => {
            if (request.windowId === undefined) return;
            setWatchTarget({
              computerId: request.computerId,
              windowId: request.windowId,
              appId: request.appId,
            });
          }}
        />
      ))}
      {watchTarget ? (
        <WatchCard
          threadRef={threadRef}
          target={watchTarget}
          watching={watching}
          onToggle={() => setWatching(!watching)}
          onDismiss={() => {
            setWatching(false);
            setWatchTarget(null);
          }}
        />
      ) : null}
    </>
  );
}

function ComputerConsentCard({
  request,
  threadRef,
  onAllowed,
}: {
  readonly request: ComputerConsentRequest;
  readonly threadRef: ScopedThreadRef;
  readonly onAllowed: () => void;
}) {
  const m = useMessages();
  const gt = useGT();
  const respond = useAtomCommand(computerEnvironment.respond);
  const canRespond = useAtomValue(
    computerEnvironment.respond.permissionAtom(threadRef.environmentId),
  );
  const [responding, setResponding] = useState(false);
  const answer = async (scope: ComputerConsentScope) => {
    setResponding(true);
    const outcome = await respond({
      environmentId: threadRef.environmentId,
      input: { requestId: request.requestId, scope },
    });
    setResponding(false);
    if (outcome._tag === "Success" && scope !== "deny") onAllowed();
  };
  const appLabel = request.appName ?? formatComputerAppName(request.appId);
  const scopes = consentScopesForReason(request.reason);
  return (
    <ComposerBanner.Attachment>
      <ComposerBanner.Root variant="warning" role="group" aria-label={gt`Computer access request`}>
        <ComposerBanner.Row layout="approval">
          <ComposerBanner.Icon>
            <ShieldIcon />
          </ComposerBanner.Icon>
          <ComposerBanner.Content className="text-sm font-medium wrap-anywhere">
            {m(CONSENT_QUESTION[request.reason](appLabel))}
          </ComposerBanner.Content>
          <ComposerBanner.Actions>
            {scopes.map((scope) => (
              <Button
                key={scope}
                size="sm"
                variant={scope === "once" ? "default" : "outline"}
                disabled={!canRespond || responding}
                onClick={() => void answer(scope)}
              >
                {m(CONSENT_SCOPE_LABELS[scope])}
              </Button>
            ))}
          </ComposerBanner.Actions>
        </ComposerBanner.Row>
      </ComposerBanner.Root>
    </ComposerBanner.Attachment>
  );
}

function ComputerSetupCard({
  setup,
  threadRef,
  onChanged,
}: {
  readonly setup: NonNullable<ReturnType<typeof computerSetupNeed>>;
  readonly threadRef: ScopedThreadRef;
  readonly onChanged: () => void;
}) {
  const gt = useGT();
  const update = useAtomCommand(computerEnvironment.updateSettings);
  const canUpdate = useAtomValue(
    computerEnvironment.updateSettings.permissionAtom(threadRef.environmentId),
  );
  const { computer, alternatives } = setup;
  const switchTo = async (computerId: string) => {
    const outcome = await update({
      environmentId: threadRef.environmentId,
      input: { defaultComputerId: computerId },
    });
    if (outcome._tag === "Success") onChanged();
  };
  return (
    <ComposerBanner.Attachment>
      <ComposerBanner.Root variant="info" role="group" aria-label={gt`Computer setup`}>
        <ComposerBanner.Row layout="approval">
          <ComposerBanner.Icon>
            <MonitorIcon />
          </ComposerBanner.Icon>
          <ComposerBanner.Content className="text-sm font-medium wrap-anywhere">
            {computer.reachable
              ? gt`${{ computer: computer.label }} needs permissions before the agent can use it.`
              : gt`${{ computer: computer.label }} is not reachable.`}
          </ComposerBanner.Content>
          <ComposerBanner.Actions>
            <ComputerSetupActions computer={computer} />
            {alternatives.map((other) => (
              <Button
                key={other.computerId}
                size="sm"
                disabled={!canUpdate}
                onClick={() => void switchTo(other.computerId)}
              >
                {gt`Continue on ${{ computer: other.label }}`}
              </Button>
            ))}
          </ComposerBanner.Actions>
        </ComposerBanner.Row>
      </ComposerBanner.Root>
    </ComposerBanner.Attachment>
  );
}

function WatchCard({
  threadRef,
  target,
  watching,
  onToggle,
  onDismiss,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly target: WatchTarget;
  readonly watching: boolean;
  readonly onToggle: () => void;
  readonly onDismiss: () => void;
}) {
  const gt = useGT();
  return (
    <ComposerBanner.Attachment>
      <ComposerBanner.Root role="group" aria-label={gt`Agent window`}>
        <ComposerBanner.Row>
          <ComposerBanner.Icon>
            <MonitorIcon />
          </ComposerBanner.Icon>
          <ComposerBanner.Content className="truncate">
            {gt`The agent is using ${{ app: formatComputerAppName(target.appId) }}`}
          </ComposerBanner.Content>
          <ComposerBanner.Actions>
            <Button size="xs" variant="ghost" aria-expanded={watching} onClick={onToggle}>
              {watching ? <EyeOffIcon /> : <EyeIcon />}
              {watching ? gt`Hide` : gt`Watch`}
            </Button>
            <ComposerBanner.Dismiss aria-label={gt`Dismiss`} onClick={onDismiss} />
          </ComposerBanner.Actions>
        </ComposerBanner.Row>
        {watching ? (
          <ComposerBanner.Body className="pe-2 pb-2">
            <ScreenTile
              environmentId={threadRef.environmentId}
              threadId={threadRef.threadId}
              computerId={target.computerId}
              windowId={target.windowId}
            />
          </ComposerBanner.Body>
        ) : null}
      </ComposerBanner.Root>
    </ComposerBanner.Attachment>
  );
}
