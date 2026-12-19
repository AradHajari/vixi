import { useAtomValue } from "@effect/atom-react";
import type { ComputerStreamFrame, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { useGT } from "gt-react";
import { HandIcon, PauseIcon, PlayIcon, SquareIcon } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { useOwnerWindow } from "~/lib/ownerWindow";
import { cn } from "../../lib/utils";
import { computerEnvironment } from "../../state/computer";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { cursorPlacement, shouldStream } from "./computer.logic";

const NO_STREAM_ATOM = Atom.make(AsyncResult.initial<ComputerStreamFrame, never>()).pipe(
  Atom.withLabel("environment-data:computer:stream:none"),
);

/**
 * A live view of the window an agent is driving. It subscribes only while on screen in a visible
 * tab and not paused; the host captures only while someone is subscribed.
 */
export function ScreenTile({
  environmentId,
  threadId,
  computerId,
  windowId,
  className,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly computerId: string;
  readonly windowId: number;
  readonly className?: string;
}) {
  const gt = useGT();
  const view = useOwnerWindow();
  const rootRef = useRef<HTMLDivElement>(null);
  const [intersecting, setIntersecting] = useState(false);
  const [paused, setPaused] = useState(false);
  const documentVisible = useSyncExternalStore(
    (onChange) => {
      view.document.addEventListener("visibilitychange", onChange);
      return () => view.document.removeEventListener("visibilitychange", onChange);
    },
    () => view.document.visibilityState === "visible",
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Follows whether the tile is on screen, which only an IntersectionObserver reports.
  useEffect(() => {
    const node = rootRef.current;
    const nodeWindow = node?.ownerDocument.defaultView;
    if (!node || !nodeWindow) return;
    const observer = new nodeWindow.IntersectionObserver((entries) =>
      setIntersecting(entries.at(-1)?.isIntersecting ?? false),
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const streaming = shouldStream({ intersecting, documentVisible, paused });
  const result = useAtomValue(
    streaming
      ? computerEnvironment.stream({ environmentId, input: { computerId, windowId } })
      : NO_STREAM_ATOM,
  );
  const frame = AsyncResult.getOrElse(result, () => null);
  const cursor = frame ? cursorPlacement(frame) : null;
  const stop = useAtomCommand(computerEnvironment.stop);
  const canStop = useAtomValue(computerEnvironment.stop.permissionAtom(environmentId));

  const stopAgent = () => stop({ environmentId, input: { threadId } });
  const takeControl = async () => {
    const outcome = await stopAgent();
    if (outcome._tag !== "Success") return;
    toastManager.add({
      type: "info",
      title: gt`You have control`,
      description: gt`The agent stopped. Send a message to let it continue.`,
    });
  };

  return (
    <div
      ref={rootRef}
      role="group"
      aria-label={gt`Live view of the agent's window`}
      className={cn("flex min-w-0 flex-col gap-2", className)}
    >
      <div className="relative overflow-hidden rounded-lg border border-border bg-muted/40">
        {frame && streaming ? (
          <img
            src={`data:${frame.mime};base64,${frame.data}`}
            width={frame.width}
            height={frame.height}
            alt={gt`The agent's window`}
            className="block h-auto w-full"
            draggable={false}
          />
        ) : (
          <div className="flex aspect-video items-center justify-center text-xs text-muted-foreground">
            {paused ? gt`Paused` : streaming ? gt`Connecting…` : gt`Not watching`}
          </div>
        )}
        {frame && streaming && cursor && frame.cursor ? (
          <span
            aria-hidden
            className="pointer-events-none absolute"
            style={{ left: cursor.left, top: cursor.top }}
          >
            <span className="absolute -top-1.5 -left-1.5 size-3 rounded-full border-2 border-white bg-primary shadow" />
            <span
              className={cn(
                "absolute top-2 max-w-48 truncate rounded bg-primary px-1.5 py-0.5 text-3xs font-medium text-primary-foreground shadow",
                cursor.labelSide === "left" ? "right-2" : "left-2",
              )}
            >
              {frame.cursor.action
                ? `${frame.cursor.label} · ${frame.cursor.action}`
                : frame.cursor.label}
            </span>
          </span>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button size="sm" variant="outline" onClick={() => setPaused(!paused)}>
          {paused ? <PlayIcon /> : <PauseIcon />}
          {paused ? gt`Resume view` : gt`Pause view`}
        </Button>
        <Button size="sm" variant="outline" disabled={!canStop} onClick={() => void stopAgent()}>
          <SquareIcon />
          {gt`Stop agent`}
        </Button>
        <Button size="sm" disabled={!canStop} onClick={() => void takeControl()}>
          <HandIcon />
          {gt`Take control`}
        </Button>
      </div>
    </div>
  );
}
