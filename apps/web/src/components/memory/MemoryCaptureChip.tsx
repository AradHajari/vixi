import { useAtomValue } from "@effect/atom-react";
import type { MemoryCaptureEvent, ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { BrainIcon } from "lucide-react";
import { useState } from "react";

import { memoryEnvironment, useMemorySupported } from "../../state/memory";
import { useEnvironmentQueryData } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { ComposerBanner } from "../chat/ComposerBanner";
import { Button } from "../ui/button";

/** "Memory updated · Undo" after passive capture saved something from this thread's last turn. */
export function MemoryCaptureChip({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const supported = useMemorySupported(threadRef.environmentId);
  const event = useEnvironmentQueryData(
    supported
      ? memoryEnvironment.captures({ environmentId: threadRef.environmentId, input: {} })
      : null,
  );
  const [settled, setSettled] = useState<number | null>(null);
  if (!event || event.threadId !== threadRef.threadId || event.at === settled) return null;
  return (
    <CaptureChip
      key={event.at}
      event={event}
      threadRef={threadRef}
      onSettled={() => setSettled(event.at)}
    />
  );
}

function CaptureChip({
  event,
  threadRef,
  onSettled,
}: {
  readonly event: MemoryCaptureEvent;
  readonly threadRef: ScopedThreadRef;
  readonly onSettled: () => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const undo = useAtomCommand(memoryEnvironment.undoCapture);
  const canUndo = useAtomValue(
    memoryEnvironment.undoCapture.permissionAtom(threadRef.environmentId),
  );
  const [busy, setBusy] = useState(false);
  // Reinforcing an existing memory changes no text, so there is nothing to take back.
  const undoable = event.items.filter((item) => item.status !== "reinforced");
  const summary = event.items.map((item) => `“${item.text}”`).join(", ");
  const revert = async () => {
    setBusy(true);
    const outcome = await undo({
      environmentId: threadRef.environmentId,
      input: { items: undoable },
    });
    setBusy(false);
    if (outcome._tag === "Success") onSettled();
  };
  return (
    <ComposerBanner.Attachment>
      <ComposerBanner.Root variant="info" role="status" aria-label={gt`Memory updated`}>
        <ComposerBanner.Row>
          <ComposerBanner.Icon>
            <BrainIcon />
          </ComposerBanner.Icon>
          <ComposerBanner.Content className="min-w-0 truncate text-sm">
            <span className="font-medium">{gt`Memory updated`}</span>{" "}
            <span className="text-muted-foreground">{summary}</span>
          </ComposerBanner.Content>
          <ComposerBanner.Actions>
            <Button size="xs" variant="ghost" onClick={() => void navigate({ to: "/memory" })}>
              {gt({ context: "button, open the Memory view" })`View`}
            </Button>
            {undoable.length > 0 && canUndo ? (
              <Button size="xs" variant="outline" disabled={busy} onClick={() => void revert()}>
                {gt({ context: "button, revert what memory just saved" })`Undo`}
              </Button>
            ) : null}
            <ComposerBanner.Dismiss aria-label={gt`Dismiss`} onClick={onSettled} />
          </ComposerBanner.Actions>
        </ComposerBanner.Row>
      </ComposerBanner.Root>
    </ComposerBanner.Attachment>
  );
}
