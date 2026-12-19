import type { EnvironmentId } from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import { XIcon } from "lucide-react";
import { useState } from "react";

import { ServerBrowserSurface } from "~/browser/ServerBrowserSurface";
import { Button } from "../ui/button";
import { useBrowserExtension } from "./ConnectBrowserPanel";

/**
 * The user's own Chrome tab, live, in the preview panel: the tab this thread's agent drives
 * through the extension, or a device the user chose to watch. It reuses the preview-stream
 * socket; a hidden panel unmounts it, which closes the socket and stops the extension's capture.
 */
export function ExtensionLivePreview(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: string;
  readonly visible: boolean;
  readonly watchDeviceId: string | null;
  readonly onStopWatching: () => void;
}) {
  const gt = useGT();
  const { state } = useBrowserExtension(props.environmentId);
  const threadTarget = state?.threadTargets?.[props.threadId] ?? null;
  const deviceId = props.watchDeviceId ?? threadTarget?.deviceId ?? null;
  const device = state?.devices.find((candidate) => candidate.deviceId === deviceId) ?? null;
  const tabId =
    props.watchDeviceId === null && threadTarget?.tabId != null ? threadTarget.tabId : null;
  const streamTabId =
    device === null ? null : `ext:${device.deviceId}${tabId === null ? "" : `:${tabId}`}`;
  const [dismissed, setDismissed] = useState<string | null>(null);
  if (
    !props.visible ||
    device === null ||
    !device.online ||
    streamTabId === null ||
    dismissed === streamTabId
  ) {
    return null;
  }
  return (
    <div className="absolute inset-0 z-20 flex flex-col bg-background">
      <div className="flex h-8 shrink-0 items-center gap-2 border-b border-border px-2 text-xs">
        <span aria-hidden className="size-2 shrink-0 rounded-full bg-success" />
        <span className="min-w-0 flex-1 truncate">
          <T>
            Live in your Chrome: <Var>{device.label}</Var>
          </T>
        </span>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={gt`Stop showing your Chrome`}
          onClick={() => {
            setDismissed(streamTabId);
            props.onStopWatching();
          }}
        >
          <XIcon />
        </Button>
      </div>
      <div className="relative min-h-0 flex-1">
        <ServerBrowserSurface
          key={streamTabId}
          environmentId={props.environmentId}
          threadId={props.threadId}
          tabId={streamTabId}
          visible
          className="absolute inset-0 h-full w-full"
        />
      </div>
    </div>
  );
}
