import {
  mcpAppStyleVariables,
  McpAppHostRefusal,
  type McpAppHost,
  type McpAppHostContext,
} from "@t3tools/client-runtime/mcp-apps";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { isNightbookError, type EnvironmentId, type NightbookRequest } from "@t3tools/contracts";
import { injectMcpAppCsp, injectMcpAppDocumentBootstrap } from "@t3tools/shared/mcpApp";
import { useGT, useLocale } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { APP_VERSION } from "~/branding";
import { useOpenInSystemBrowser } from "~/browser/useOpenInSystemBrowser";
import { isElectron } from "~/env";
import { useHtmlRenderTheme } from "~/hooks/useHtmlRenderTheme";
import { useStableCallback } from "~/hooks/useStableCallback";
import { randomUUID } from "~/lib/utils";
import { nightbookEnvironment } from "~/state/nightbook";
import { useAtomCommand } from "~/state/use-atom-command";

import { attachMcpAppDocumentLink } from "../chat/mcpAppDocumentLink";
import { makeNightbookHost } from "./nightbookHost";

export function NightbookWindow({
  environmentId,
  html,
  onStop,
}: {
  readonly environmentId: EnvironmentId;
  readonly html: string;
  /** The page went away or never started, so it no longer gets answers. */
  readonly onStop: () => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const theme = useHtmlRenderTheme();
  const openLink = useOpenInSystemBrowser(environmentId);
  const send = useAtomCommand(nightbookEnvironment.request, { reportFailure: false });
  const hostRef = useRef<McpAppHost | null>(null);
  const [proof] = useState(randomUUID);

  const request = useStableCallback(async (input: NightbookRequest) => {
    const result = await send({ environmentId, input });
    if (result._tag !== "Success") {
      const error = squashAtomCommandFailure(result);
      throw isNightbookError(error) && error.help !== null
        ? new McpAppHostRefusal({ message: `${error.message.replace(/\.$/, "")}. ${error.help}` })
        : error;
    }
    if (result.value.installed) return result.value.answer;
    throw new McpAppHostRefusal({ message: gt`Nightbook is not installed on this computer.` });
  });

  const hostContext = useStableCallback((frame: HTMLIFrameElement): McpAppHostContext => ({
    theme: theme.appearance,
    styles: { variables: mcpAppStyleVariables(theme.variables) },
    displayMode: "fullscreen",
    availableDisplayModes: ["fullscreen"],
    containerDimensions: { width: frame.clientWidth, height: frame.clientHeight },
    platform: isElectron ? "desktop" : "web",
    locale,
    nightbook: { write: true },
  }));

  const attach = useStableCallback((frame: HTMLIFrameElement) => {
    const link = attachMcpAppDocumentLink(frame, proof, (data) => host.receive(data), onStop);
    const host = makeNightbookHost({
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
      srcDoc={injectMcpAppDocumentBootstrap(injectMcpAppCsp(html, undefined), proof)}
      title={gt({ context: "what agents remember about the user" })`Memory`}
      // Without allow-same-origin the page cannot reach the app or its session.
      sandbox="allow-scripts"
      // Its copy buttons: it may write to the clipboard, not read it.
      allow="clipboard-write"
      className="block min-h-0 w-full flex-1 border-0"
      style={{ colorScheme: theme.appearance }}
    />
  );
}
