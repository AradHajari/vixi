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

const VIXI_ARROW_PATH =
  "M3.6 3.1c-1.1-.4-2.1.6-1.7 1.7l6.5 19c.4 1.1 1.9 1.1 2.3 0l3.1-8.2 8.2-3.1c1.1-.4 1.1-1.9 0-2.3L3.6 3.1Z";
const VIXI_LOGO_SQUARES =
  "M30 0H94A30 30 0 0 1 124 30V94A30 30 0 0 1 94 124H30A30 30 0 0 1 0 94V30A30 30 0 0 1 30 0ZM322 0H386A30 30 0 0 1 416 30V94A30 30 0 0 1 386 124H322A30 30 0 0 1 292 94V30A30 30 0 0 1 322 0ZM30 292H94A30 30 0 0 1 124 322V386A30 30 0 0 1 94 416H30A30 30 0 0 1 0 386V322A30 30 0 0 1 30 292ZM322 292H386A30 30 0 0 1 416 322V386A30 30 0 0 1 386 416H322A30 30 0 0 1 292 386V322A30 30 0 0 1 322 292Z";
const VIXI_LOGO_STAR =
  "M145 21L197.58 177.06A11 11 0 0 0 218.42 177.06L271 21L271 94A51 51 0 0 0 322 145L395 145L238.94 197.58A11 11 0 0 0 238.94 218.42L395 271L322 271A51 51 0 0 0 271 322L271 395L218.42 238.94A11 11 0 0 0 197.58 238.94L145 395L145 322A51 51 0 0 0 94 271L21 271L177.06 218.42A11 11 0 0 0 177.06 197.58L21 145L94 145A51 51 0 0 0 145 94L145 21Z";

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
      className={cn("flex min-w-0 flex-col gap-2.5", className)}
    >
      <div
        className={cn(
          "relative overflow-hidden rounded-lg border bg-muted/40",
          streaming ? "border-vixi-brand/80" : "border-border",
        )}
      >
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
        {streaming ? (
          <div
            aria-hidden
            className="pointer-events-none absolute inset-0 rounded-[inherit] shadow-vixi-frame"
          />
        ) : null}
        {frame && streaming && cursor && frame.cursor ? (
          <span
            aria-hidden
            className="pointer-events-none absolute transition-[left,top] duration-200 ease-out"
            style={{ left: cursor.left, top: cursor.top }}
          >
            <svg
              viewBox="0 0 24 24"
              className="absolute -top-0.75 -left-0.75 size-5 overflow-visible drop-shadow-vixi-cursor"
            >
              <path
                d={VIXI_ARROW_PATH}
                fill="var(--color-vixi-brand)"
                stroke="var(--color-zinc-25)"
                strokeWidth="1.6"
                strokeLinejoin="round"
              />
            </svg>
            <span
              className={cn(
                "absolute top-4 max-w-52 truncate rounded-full bg-vixi-stage/92 px-2.5 py-0.5 text-3xs font-semibold text-vixi-stage-fg shadow-lg ring-1 ring-white/15",
                cursor.labelSide === "left" ? "right-2.5" : "left-3.5",
              )}
            >
              {frame.cursor.action
                ? `${frame.cursor.label} · ${frame.cursor.action}`
                : frame.cursor.label}
            </span>
          </span>
        ) : null}
      </div>
      <div className="flex justify-center">
        <div className="inline-flex max-w-full flex-wrap items-center gap-2 rounded-full bg-vixi-stage/88 py-1.5 pr-1.5 pl-3 text-vixi-stage-fg shadow-vixi-dock backdrop-blur-xl">
          <svg viewBox="0 0 416 416" aria-hidden className="size-4.5 shrink-0">
            <path d={VIXI_LOGO_SQUARES} fill="var(--color-zinc-25)" />
            <path d={VIXI_LOGO_STAR} fill="var(--color-vixi-brand)" />
          </svg>
          <div className="flex flex-wrap items-center gap-1">
            <Button
              size="sm-pill"
              variant="media-action"
              disabled={!canStop}
              onClick={() => void takeControl()}
            >
              <HandIcon />
              {gt`Take control`}
            </Button>
            <Button size="sm-pill" variant="media-action" onClick={() => setPaused(!paused)}>
              {paused ? <PlayIcon /> : <PauseIcon />}
              {paused ? gt`Resume view` : gt`Pause view`}
            </Button>
            <Button
              size="sm-pill"
              variant="media-danger"
              disabled={!canStop}
              onClick={() => void stopAgent()}
            >
              <SquareIcon />
              {gt`Stop agent`}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
