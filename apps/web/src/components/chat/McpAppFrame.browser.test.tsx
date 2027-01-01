import { EnvironmentId, ThreadId, TurnItemId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  injectMcpAppDocumentBootstrap,
  MCP_APP_DOCUMENT_MESSAGE,
  MCP_APP_DOCUMENT_TIMEOUT_MS,
} from "@t3tools/shared/mcpApp";

import "~/index.css";
import { fakeTimers, render } from "../../../test/render";

const DOCUMENT_PROOF = "document-proof";

const sizeChanged = (height: number) =>
  `parent.postMessage({ jsonrpc: "2.0", method: "ui/notifications/size-changed", params: { height: ${height} } }, "*");`;
const REPLACEMENT_URL = `data:text/html,${encodeURIComponent("<p>App documentation</p>")}`;
// Served as the server serves an app: the document bootstrap is its first script.
const NAVIGATING_APP_HTML = injectMcpAppDocumentBootstrap(
  `<script>
addEventListener("message", (event) => {
  if (event.data === "leave") location.href = ${JSON.stringify(REPLACEMENT_URL)};
  else if (event.data?.id === "init") ${sizeChanged(321)}
});
parent.postMessage({ jsonrpc: "2.0", id: "init", method: "ui/initialize", params: {} }, "*");
</script>`,
  DOCUMENT_PROOF,
);

// What an app asks its host for: a resource, a tool call and a model-context update.
const HOST_REQUESTS = `
const ask = (id, method, params) => parent.postMessage({ jsonrpc: "2.0", id, method, params }, "*");
ask("init", "ui/initialize", {});
ask(1, "resources/read", { uri: "ui://demo/other" });
ask(2, "tools/call", { name: "list", arguments: {} });
ask(3, "ui/update-model-context", { content: [{ type: "text", text: "note" }] });
${sizeChanged(777)}`;

const asset = vi.hoisted(() => ({ html: "", proof: undefined as string | undefined }));
const commands = vi.hoisted(() => ({
  labels: [] as Array<string>,
  owner: "other" as unknown,
  nightbook: [] as Array<unknown>,
  item: undefined as unknown,
}));
const setup = (html: string, proof: string | null = DOCUMENT_PROOF) => {
  asset.html = html;
  asset.proof = proof ?? undefined;
  commands.labels = [];
  commands.nightbook = [];
  commands.item = undefined;
};

vi.mock(import("~/state/use-atom-command"), () => ({
  useAtomCommand: ((command: { readonly label: string }) =>
    async (value: { readonly input: unknown }) => {
      commands.labels.push(command.label);
      if (command.label.endsWith("nightbook:card"))
        return { _tag: "Success", value: commands.owner };
      if (command.label.endsWith("nightbook:request")) {
        commands.nightbook.push(value.input);
        return { _tag: "Success", value: { installed: true, running: true, answer: null } };
      }
      return {
        _tag: "Success",
        value: { callable: true, readOnly: true, content: [], contents: [] },
      };
    }) as never,
}));

vi.mock(import("~/state/queries"), async (importOriginal) => ({
  ...(await importOriginal()),
  useTurnItemDetail: () => ({ data: { item: commands.item } }) as never,
}));

vi.mock(import("~/assets/longLivedAssetUrls"), () => ({
  useLongLivedAssetUrl: () => ({
    _tag: "Success",
    url: `data:text/html,${encodeURIComponent(asset.html)}`,
    ...(asset.proof === undefined ? {} : { mcpAppDocumentProof: asset.proof }),
    expiresAt: Date.now() + 60 * 60_000,
  }),
}));

import { McpAppFrame } from "./McpAppFrame";
import { attachMcpAppDocumentLink } from "./mcpAppDocumentLink";

describe("McpAppFrame", () => {
  it("stops the bridge when the app navigates away", async () => {
    setup(NAVIGATING_APP_HTML);
    const element = () => (
      <McpAppFrame
        environmentId={EnvironmentId.make("environment")}
        threadId={ThreadId.make("thread")}
        conversationThreadId={ThreadId.make("thread")}
        itemId={TurnItemId.make("item")}
        revision="1"
        app={{
          attachmentId: "attachment",
          server: "Demo",
          tool: "show",
          resourceUri: "ui://demo/app",
        }}
        onSendMessage={undefined}
      />
    );
    await using screen = await render(element());
    const frame = screen.getByTitle("Demo app").element() as HTMLIFrameElement;
    const row = frame.parentElement!.parentElement!;
    // The app resizes only after the host's answer reached it, so the bridge works both ways.
    await expect.element(row).toHaveStyle({ height: "321px", borderTopWidth: "0px" });

    // A tool update hands the row an equal app in a new object, which re-attaches the host.
    await screen.rerender(element());
    frame.contentWindow!.postMessage("leave", "*");
    await expect
      .element(screen.getByText("The Demo app left its page and was stopped"))
      .toBeInTheDocument();
    expect(row.style.height).toBe("321px");
  });

  it("reports an unsupported server before mounting the app", async () => {
    setup("<p>Saved app</p>", null);
    await using screen = await render(
      <McpAppFrame
        environmentId={EnvironmentId.make("environment")}
        threadId={ThreadId.make("thread")}
        conversationThreadId={ThreadId.make("thread")}
        itemId={TurnItemId.make("item")}
        revision="1"
        app={{
          attachmentId: "attachment",
          server: "Demo",
          tool: "show",
          resourceUri: "ui://demo/app",
        }}
        onSendMessage={undefined}
      />,
    );

    await expect
      .element(
        screen.getByText(
          "The Demo app needs a newer Vixi server on this environment. Update the server to use it.",
        ),
      )
      .toBeInTheDocument();
    expect(screen.getByTitle("Demo app").query()).toBeNull();
    expect(commands.labels).toEqual([]);
  });

  it("frames an app that requests a border without shrinking its height", async () => {
    setup(NAVIGATING_APP_HTML);
    const renderFrame = (prefersBorder: boolean) => (
      <McpAppFrame
        environmentId={EnvironmentId.make("environment")}
        threadId={ThreadId.make("thread")}
        conversationThreadId={ThreadId.make("thread")}
        itemId={TurnItemId.make("item")}
        revision="1"
        app={{
          attachmentId: "attachment",
          server: "Demo",
          tool: "show",
          resourceUri: "ui://demo/app",
          prefersBorder,
        }}
        onSendMessage={undefined}
      />
    );
    await using screen = await render(renderFrame(true));
    const frame = screen.getByTitle("Demo app").element() as HTMLIFrameElement;
    const row = frame.parentElement!.parentElement!;
    await expect.element(row).toHaveStyle({ height: "321px", borderTopWidth: "1px" });
    expect(frame.clientHeight).toBe(321);

    await screen.rerender(renderFrame(false));
    await expect.element(row).toHaveStyle({ height: "321px", borderTopWidth: "0px" });
  });

  it("answers an app whose document carries the bootstrap", async () => {
    setup(injectMcpAppDocumentBootstrap(`<script>${HOST_REQUESTS}</script>`, DOCUMENT_PROOF));
    await using screen = await render(
      <McpAppFrame
        environmentId={EnvironmentId.make("environment")}
        threadId={ThreadId.make("thread")}
        conversationThreadId={ThreadId.make("thread")}
        itemId={TurnItemId.make("item")}
        revision="1"
        app={{
          attachmentId: "attachment",
          server: "Demo",
          tool: "show",
          resourceUri: "ui://demo/app",
        }}
        onSendMessage={undefined}
      />,
    );
    const frame = screen.getByTitle("Demo app").element() as HTMLIFrameElement;
    await expect.element(frame.parentElement!.parentElement!).toHaveStyle({ height: "777px" });
    await vi.waitFor(() =>
      expect(commands.labels.toSorted()).toEqual([
        "environment-command:mcp-apps:call-tool",
        "environment-command:mcp-apps:read-resource",
        "environment-command:mcp-apps:tool-info",
        "environment-command:mcp-apps:update-model-context",
      ]),
    );
  });

  it.each(["nightbook", "other"])(
    "sends the requests of a Nightbook card to Nightbook only when the page is its own: %s",
    async (owner) => {
      const change = { method: "PUT", path: "/api/notes/n1", body: { title: "Tea" } };
      setup(
        injectMcpAppDocumentBootstrap(
          `<script>
const ask = (id, method, params) => parent.postMessage({ jsonrpc: "2.0", id, method, params }, "*");
let answers = 0, mayWrite = false;
addEventListener("message", (event) => {
  const context = event.data?.id === "init" ? event.data.result.hostContext : event.data?.method === "ui/notifications/host-context-changed" ? event.data.params : {};
  mayWrite ||= context.nightbook?.write === true;
  if (event.data?.id === 1 || event.data?.id === 2) answers += 1;
  if (answers === 2 && mayWrite === ${owner === "nightbook"}) ${sizeChanged(222)}
});
ask("init", "ui/initialize", {});
ask(undefined, "ui/notifications/initialized", {});
ask(1, "resources/read", { uri: "nightbook://api/around?ids=n1" });
ask(2, "tools/call", { name: "window", arguments: ${JSON.stringify(change)} });
</script>`,
          DOCUMENT_PROOF,
        ),
      );
      commands.owner = owner;
      await using screen = await render(
        <McpAppFrame
          environmentId={EnvironmentId.make("environment")}
          threadId={ThreadId.make("thread")}
          conversationThreadId={ThreadId.make("thread")}
          itemId={TurnItemId.make("item")}
          revision="1"
          app={{
            attachmentId: "attachment",
            server: "nightbook",
            tool: "recall",
            resourceUri: "ui://nightbook/card",
          }}
          onSendMessage={undefined}
        />,
      );
      const frame = screen.getByTitle("nightbook app").element() as HTMLIFrameElement;
      await expect.element(frame.parentElement!.parentElement!).toHaveStyle({ height: "222px" });
      const isOwn = owner === "nightbook";
      // Nobody clicked, so the read must not start a Nightbook that was stopped.
      expect(commands.nightbook).toEqual(
        isOwn
          ? [
              { method: "GET", path: "/api/around?ids=n1", start: false },
              { ...change, start: true },
            ]
          : [],
      );
      expect(commands.labels.includes("environment-command:mcp-apps:read-resource")).toBe(!isOwn);
    },
  );

  it("shows a card of an older Nightbook with the page of the running one", async () => {
    const page = (height: number, more = "") => `<!doctype html><html data-call><script>
const ask = (id, method, params) => parent.postMessage({ jsonrpc: "2.0", id, method, params }, "*");
let mayWrite;
addEventListener("message", (event) => {
  if (event.data?.id === "init") mayWrite = event.data.result.hostContext.nightbook?.write === true;
  // It has to hear of the call too, or it has nothing to show.
  if (event.data?.params?.content?.[0].text === "Saved as [n1]." && mayWrite === ${height === 222}) ${sizeChanged(height)}
});
ask("init", "ui/initialize", {});
ask(undefined, "ui/notifications/initialized", {});
ask(1, "resources/read", { uri: "ui://nightbook/api/around?ids=n1&from=${height}" });
${more}</script></html>`;
    // The old one asks for two things at once, and may not write with either.
    setup(
      injectMcpAppDocumentBootstrap(
        page(
          111,
          'ask(2, "tools/call", { name: "window", arguments: { method: "POST", path: "/api/mark" } });',
        ),
        DOCUMENT_PROOF,
      ),
    );
    commands.owner = { html: page(222) };
    commands.item = {
      type: "dynamic_tool",
      input: { text: "Tea" },
      output: { result: { content: [{ type: "text", text: "Saved as [n1]." }] } },
    };
    await using screen = await render(
      <McpAppFrame
        environmentId={EnvironmentId.make("environment")}
        threadId={ThreadId.make("thread")}
        conversationThreadId={ThreadId.make("thread")}
        itemId={TurnItemId.make("item")}
        revision="1"
        app={{
          attachmentId: "attachment",
          server: "nightbook",
          tool: "recall",
          resourceUri: "ui://nightbook/card",
        }}
        onSendMessage={undefined}
      />,
    );
    await vi.waitFor(() => {
      const frame = screen.getByTitle("nightbook app").element() as HTMLIFrameElement;
      expect(frame.srcdoc).toContain("from=222");
      expect(frame.parentElement!.parentElement!.style.height).toBe("222px");
    });
    await vi.waitFor(() =>
      expect(commands.nightbook).toEqual([
        { method: "GET", path: "/api/around?ids=n1&from=222", start: false },
      ]),
    );
    expect(commands.labels.filter((label) => label.includes("mcp-apps:read"))).toEqual([]);
  });

  it("opens a same-environment thread link in T3 instead of a browser tab", async () => {
    const target = "https://web.tavix.dev/threads/environment/other-thread";
    setup(
      injectMcpAppDocumentBootstrap(
        `<script>
addEventListener("message", (event) => {
  if (event.data === "tap") parent.postMessage({ jsonrpc: "2.0", id: "link", method: "ui/open-link", params: { url: ${JSON.stringify(target)} } }, "*");
  else if (event.data?.id === "init") ${sizeChanged(200)}
  else if (event.data?.id === "link") parent.postMessage({ answered: event.data }, "*");
});
parent.postMessage({ jsonrpc: "2.0", id: "init", method: "ui/initialize", params: {} }, "*");
</script>`,
        DOCUMENT_PROOF,
      ),
    );
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    await using screen = await render(
      <McpAppFrame
        environmentId={EnvironmentId.make("environment")}
        threadId={ThreadId.make("thread")}
        conversationThreadId={ThreadId.make("thread")}
        itemId={TurnItemId.make("item")}
        revision="1"
        app={{
          attachmentId: "attachment",
          server: "Demo",
          tool: "show",
          resourceUri: "ui://demo/app",
        }}
        onSendMessage={undefined}
      />,
    );
    const frame = screen.getByTitle("Demo app").element() as HTMLIFrameElement;
    await expect.element(frame.parentElement!.parentElement!).toHaveStyle({ height: "200px" });
    const answered = new Promise((resolve) =>
      addEventListener("message", (event) => event.data?.answered && resolve(event.data.answered)),
    );
    // A tap inside the app: the frame has focus and the page has user activation.
    frame.focus();
    Object.defineProperty(navigator, "userActivation", {
      configurable: true,
      value: { isActive: true, hasBeenActive: true },
    });
    try {
      frame.contentWindow!.postMessage("tap", "*");
      await answered;
      expect(open).not.toHaveBeenCalledWith(target, expect.anything(), expect.anything());
    } finally {
      Reflect.deleteProperty(navigator, "userActivation");
      open.mockRestore();
    }
  });
});

describe("McpApp document link", () => {
  it("closes a port with the wrong document proof", () => {
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const channel = new MessageChannel();
    const close = vi.spyOn(channel.port1, "close");
    const stop = vi.fn();
    const deliver = vi.fn();
    const link = attachMcpAppDocumentLink(frame, DOCUMENT_PROOF, deliver, stop);
    try {
      window.dispatchEvent(
        new MessageEvent("message", {
          source: frame.contentWindow,
          data: { t3: MCP_APP_DOCUMENT_MESSAGE, proof: "other-document" },
          ports: [channel.port1],
        }),
      );
      expect(stop).toHaveBeenCalledExactlyOnceWith("missing");
      expect(close).toHaveBeenCalledOnce();
      expect(deliver).not.toHaveBeenCalled();
    } finally {
      link.dispose();
      channel.port2.close();
      frame.remove();
    }
  });

  it("stops a loaded frame with no bootstrap", () => {
    using _timers = fakeTimers();
    const frame = document.createElement("iframe");
    const stop = vi.fn();
    const link = attachMcpAppDocumentLink(frame, DOCUMENT_PROOF, vi.fn(), stop);
    try {
      frame.dispatchEvent(new Event("load"));
      vi.advanceTimersByTime(MCP_APP_DOCUMENT_TIMEOUT_MS);
      expect(stop).toHaveBeenCalledExactlyOnceWith("missing");
    } finally {
      link.dispose();
    }
  });
});
