import {
  mcpAppStyleVariables,
  type McpAppHost,
  type McpAppHostContext,
} from "@t3tools/client-runtime/mcp-apps";
import type { EnvironmentId, VixiMemoryRequest } from "@t3tools/contracts";
import { injectMcpAppCsp, injectMcpAppDocumentBootstrap } from "@t3tools/shared/mcpApp";
import { T, useGT, useLocale } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { APP_VERSION } from "~/branding";
import { useOpenInSystemBrowser } from "~/browser/useOpenInSystemBrowser";
import { isElectron } from "~/env";
import { useHtmlRenderTheme } from "~/hooks/useHtmlRenderTheme";
import { useStableCallback } from "~/hooks/useStableCallback";
import { randomUUID } from "~/lib/utils";

import { attachMcpAppDocumentLink } from "../chat/mcpAppDocumentLink";
import { Button } from "../ui/button";
import { makeVixiMemoryHost, MAY_WRITE } from "./vixiMemoryHost";
import { useVixiMemoryRequest } from "./useVixiMemory";

/** Only the page can tell that the person typed something in it, and Vixi Memory's does not. */
const TYPED = "typed";
const TELLS_TYPING = `<script>addEventListener("input", () => parent.postMessage("${TYPED}", "*"), { capture: true, once: true })</script>`;

export function VixiMemoryWindow({
  environmentId,
  version,
  html,
  onUpdated,
  onEnd,
}: {
  readonly environmentId: EnvironmentId;
  readonly version: string;
  readonly html: string;
  /** Another version runs now, and the page of this one can go. */
  readonly onUpdated: () => void;
  /** Vixi Memory was stopped, or the page itself broke, so it no longer gets answers. */
  readonly onEnd: (why: "stopped" | "broken") => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const theme = useHtmlRenderTheme();
  const openLink = useOpenInSystemBrowser(environmentId);
  const hostRef = useRef<McpAppHost | null>(null);
  const [proof] = useState(randomUUID);
  const hasTyped = useRef(false);
  const [isOutdated, setIsOutdated] = useState(false);

  const ask = useVixiMemoryRequest(environmentId, (why) => {
    if (why === "stopped") onEnd("stopped");
    else if (hasTyped.current) setIsOutdated(true);
    else onUpdated();
  });
  // The page repeats this one by itself, which must not undo a `vixi-memory stop`.
  const request = useStableCallback((input: VixiMemoryRequest) =>
    ask({ ...input, version, start: input.path !== "/api/state" }),
  );

  const hostContext = useStableCallback((frame: HTMLIFrameElement): McpAppHostContext => ({
    theme: theme.appearance,
    styles: { variables: mcpAppStyleVariables(theme.variables) },
    displayMode: "fullscreen",
    availableDisplayModes: ["fullscreen"],
    containerDimensions: { width: frame.clientWidth, height: frame.clientHeight },
    platform: isElectron ? "desktop" : "web",
    locale,
    ...MAY_WRITE,
  }));

  const attach = useStableCallback((frame: HTMLIFrameElement) => {
    const link = attachMcpAppDocumentLink(
      frame,
      proof,
      (data) => {
        if (data === TYPED) hasTyped.current = true;
        else host.receive(data);
      },
      () => onEnd("broken"),
    );
    const host = makeVixiMemoryHost({
      hostVersion: APP_VERSION,
      post: link.post,
      hostContext: () => hostContext(frame),
      openLink,
      request,
    });
    hostRef.current = host;
    return () => {
      hostRef.current = null;
      host.dispose();
      link.dispose();
    };
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the page in the frame about a new theme or language
  useEffect(() => {
    hostRef.current?.updateHostContext();
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- The host reads both itself.
  }, [theme, locale]);

  return (
    <>
      {isOutdated ? (
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b px-5 py-2 text-sm">
          <p className="min-w-64 flex-1">
            <T>
              Vixi Memory was updated. If you typed something here that is not saved, copy it before
              you load the new window.
            </T>
          </p>
          <Button size="sm" onClick={onUpdated}>
            <T>Load the new window</T>
          </Button>
        </div>
      ) : null}
      <iframe
        ref={attach}
        srcDoc={injectMcpAppDocumentBootstrap(
          injectMcpAppCsp(html + TELLS_TYPING, undefined),
          proof,
        )}
        title={gt({ context: "what agents remember about the user" })`Memory`}
        // Without allow-same-origin the page cannot reach the app or its session. Its forms cannot
        // send anything, but without allow-forms it does not even hear that one was submitted.
        sandbox="allow-scripts allow-forms"
        // Its copy buttons: it may write to the clipboard, not read it.
        allow="clipboard-write"
        className="block min-h-0 w-full flex-1 border-0"
        style={{ colorScheme: theme.appearance }}
      />
    </>
  );
}
