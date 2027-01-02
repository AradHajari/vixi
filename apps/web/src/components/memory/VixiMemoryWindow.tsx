import {
  mcpAppStyleVariables,
  type McpAppHost,
  type McpAppHostContext,
} from "@t3tools/client-runtime/mcp-apps";
import type { EnvironmentId, VixiMemoryRequest } from "@t3tools/contracts";
import { injectMcpAppCsp, injectMcpAppDocumentBootstrap } from "@t3tools/shared/mcpApp";
import { useGT, useLocale } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { APP_VERSION } from "~/branding";
import { useOpenInSystemBrowser } from "~/browser/useOpenInSystemBrowser";
import { isElectron } from "~/env";
import { useHtmlRenderTheme } from "~/hooks/useHtmlRenderTheme";
import { useStableCallback } from "~/hooks/useStableCallback";
import { randomUUID } from "~/lib/utils";

import { attachMcpAppDocumentLink } from "../chat/mcpAppDocumentLink";
import { makeVixiMemoryHost, MAY_WRITE } from "./vixiMemoryHost";
import { useVixiMemoryRequest } from "./useVixiMemory";

/** Only the page can tell that the person typed something in it, and Vixi Memory's does not. */
const TYPED = "typed";
const TELLS_TYPING = `<script>addEventListener("input", () => parent.postMessage("${TYPED}", "*"), { capture: true, once: true })</script>`;

export function VixiMemoryWindow({
  environmentId,
  version,
  html,
  onTyped,
  onAnswer,
  onGone,
  onBroken,
}: {
  readonly environmentId: EnvironmentId;
  readonly version: string;
  readonly html: string;
  /** The person typed something, which is lost when this window goes. */
  readonly onTyped: () => void;
  readonly onAnswer: () => void;
  /** Vixi Memory was stopped, or another version runs now. */
  readonly onGone: (why: "stopped" | "updated") => void;
  /** The page itself broke, so it no longer gets answers. */
  readonly onBroken: () => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const theme = useHtmlRenderTheme();
  const openLink = useOpenInSystemBrowser(environmentId);
  const hostRef = useRef<McpAppHost | null>(null);
  const [proof] = useState(randomUUID);

  const ask = useVixiMemoryRequest(environmentId, onGone);
  const request = useStableCallback(async (input: VixiMemoryRequest) => {
    // The page repeats this one by itself, which must not undo a `vixi-memory stop`.
    const answer = await ask({ ...input, version, start: input.path !== "/api/state" });
    onAnswer();
    return answer;
  });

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
        if (data === TYPED) onTyped();
        else host.receive(data);
      },
      onBroken,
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
    <iframe
      ref={attach}
      srcDoc={injectMcpAppDocumentBootstrap(injectMcpAppCsp(html + TELLS_TYPING, undefined), proof)}
      title={gt({ context: "what agents remember about the user" })`Memory`}
      // Without allow-same-origin the page cannot reach the app or its session. Its forms cannot
      // send anything, but without allow-forms it does not even hear that one was submitted.
      sandbox="allow-scripts allow-forms"
      // Its copy buttons: it may write to the clipboard, not read it.
      allow="clipboard-write"
      className="block min-h-0 w-full flex-1 border-0"
      style={{ colorScheme: theme.appearance }}
    />
  );
}
