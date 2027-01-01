import { McpAppHostRefusal } from "@t3tools/client-runtime/mcp-apps";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  isNightbookError,
  type EnvironmentId,
  type NightbookRequestInput,
} from "@t3tools/contracts";
import {
  injectMcpAppCsp,
  injectMcpAppDocumentBootstrap,
  type McpAppReference,
} from "@t3tools/shared/mcpApp";
import { useGT } from "gt-react";
import { useRef, useState } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { randomUUID } from "~/lib/utils";
import { nightbookEnvironment } from "~/state/nightbook";
import { useAtomCommand } from "~/state/use-atom-command";

import { nightbookRequests } from "./nightbookHost";

/** Asks Nightbook on this computer, and refuses in the words its page shows. */
export function useNightbookRequest(
  environmentId: EnvironmentId,
  /** Nightbook was stopped, or another version than the one of the page runs now. */
  onGone: (why: "stopped" | "updated") => void,
) {
  const gt = useGT();
  const send = useAtomCommand(nightbookEnvironment.request, { reportFailure: false });
  return async (input: NightbookRequestInput) => {
    const result = await send({ environmentId, input });
    if (result._tag !== "Success") {
      const error = squashAtomCommandFailure(result);
      if (!isNightbookError(error)) throw error;
      const { message, help, needs, isNotFound = false } = error;
      throw new McpAppHostRefusal({ message, data: { error: message, help, needs }, isNotFound });
    }
    if (!result.value.installed) {
      throw new McpAppHostRefusal({ message: gt`Nightbook is not installed on this computer.` });
    }
    if (result.value.running === true) return result.value.answer;
    onGone(result.value.running === false ? "stopped" : "updated");
    throw new McpAppHostRefusal({
      message:
        result.value.running === false ? gt`Nightbook is stopped.` : gt`Nightbook was updated.`,
    });
  };
}

/** A page for the `srcDoc` of a frame, and the proof by which the app knows it. */
function framed(html: string) {
  const proof = randomUUID();
  return { proof, srcDoc: injectMcpAppDocumentBootstrap(injectMcpAppCsp(html, undefined), proof) };
}

/** Whose page a card is, and what its frame shows. */
interface Found {
  readonly attachmentId: string;
  /** The version whose page it is, or null for a page that is not Nightbook's. */
  readonly version: string | null;
  readonly page: ReturnType<typeof framed> | undefined;
}

/**
 * What an agent did with the memory, shown in the chat by Nightbook's own page. That page gets the
 * person's rights, as on the Memory page. One that only says it is Nightbook's stays with its agent.
 * In place of one from another version of Nightbook comes `page`, from the version that runs now.
 */
export function useNightbookCard(
  environmentId: EnvironmentId,
  app: McpAppReference,
  isFullscreen: boolean,
) {
  const gt = useGT();
  const check = useAtomCommand(nightbookEnvironment.card, { reportFailure: false });
  const { attachmentId } = app;
  const [found, setFound] = useState<Found>();
  const [shown, setShown] = useState(found);
  const known = shown?.attachmentId === attachmentId ? shown : undefined;
  // Full screen is the whole window, and the person may be typing in it. So a page that is there
  // already stays until they leave it, even if Nightbook was updated meanwhile.
  if (shown !== found && !(isFullscreen && known)) setShown(found);

  // The app asks when it opens the card, and the page a moment later. That is one question.
  const asking = useRef<{ readonly id: string; readonly answer: ReturnType<typeof check> }>(null);
  const askWhose = (start: boolean) => {
    if (!start && asking.current?.id === attachmentId) return asking.current.answer;
    const answer = check({ environmentId, input: { attachmentId, start } });
    asking.current = { id: attachmentId, answer };
    void answer.then(() => {
      asking.current = null;
    });
    return answer;
  };

  /** Null when this person may not change settings here. */
  const find = async (start: boolean): Promise<Found | null> => {
    const result = await askWhose(start);
    if (result._tag !== "Success") return null;
    if (result.value === "stopped") {
      throw new McpAppHostRefusal({ message: gt`Nightbook is stopped.` });
    }
    const { version, html } =
      result.value === "other" ? { version: null, html: null } : result.value;
    const next = { attachmentId, version, page: html === null ? undefined : framed(html) };
    // Several may have waited for this answer, and the page is replaced once.
    setFound((now) => (now?.attachmentId === attachmentId && now.version === version ? now : next));
    return next;
  };

  const request = useNightbookRequest(environmentId, (why) => {
    if (why === "updated") void find(false).catch(() => {});
  });

  /** Null for a page that is not Nightbook's. `clicked`: the person asks, not the page by itself. */
  const requests = useStableCallback(async (clicked: () => boolean) => {
    if (!app.resourceUri.startsWith("ui://nightbook/")) return null;
    if (known && found !== shown) {
      const message = gt`Nightbook was updated. Exit full screen to go on.`;
      throw new McpAppHostRefusal({ message });
    }
    const own = known ?? (await find(clicked()));
    const version = own?.version ?? null;
    if (version === null) return null;
    if (known === undefined && own?.page) {
      throw new McpAppHostRefusal({ message: "The app document was closed." });
    }
    return nightbookRequests((input) =>
      request({ ...input, version, start: input.method !== "GET" || clicked() }),
    );
  });

  return { isOwn: known !== undefined && known.version !== null, page: known?.page, requests };
}
