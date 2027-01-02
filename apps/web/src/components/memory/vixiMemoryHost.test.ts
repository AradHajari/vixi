import { McpAppHostRefusal } from "@t3tools/client-runtime/mcp-apps";
import type { VixiMemoryRequest } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import { makeVixiMemoryHost, MAY_WRITE } from "./vixiMemoryHost";

/** The window's side: it asks, and gets what the host posts back. */
function openWindow(answer: (input: VixiMemoryRequest) => Promise<unknown>) {
  const posted: Array<Record<string, unknown>> = [];
  const request = vi.fn(answer);
  const openLink = vi.fn(async (_url: string) => {});
  let theme: "light" | "dark" = "dark";
  const host = makeVixiMemoryHost({
    hostVersion: "1",
    post: (message) => posted.push(message as Record<string, unknown>),
    hostContext: () => ({
      theme,
      styles: { variables: {} },
      displayMode: "fullscreen",
      availableDisplayModes: ["fullscreen"],
      containerDimensions: { width: 800, height: 600 },
      platform: "web",
      locale: "de",
      ...MAY_WRITE,
    }),
    openLink,
    request,
  });
  const tell = (method: string, params: unknown = {}) =>
    host.receive({ jsonrpc: "2.0", method, params });
  let last = 0;
  const ask = async (method: string, params: unknown) => {
    const id = ++last;
    host.receive({ jsonrpc: "2.0", id, method, params });
    return await vi.waitFor(() => {
      const reply = posted.find((message) => message.id === id);
      if (reply === undefined) throw new Error("No reply yet");
      return reply;
    });
  };
  const changeTheme = () => {
    theme = "light";
    host.updateHostContext();
  };
  return { ask, tell, posted, request, openLink, changeTheme };
}

it("meets the window, lets it write, and tells it about a new theme", async () => {
  const { ask, tell, posted, changeTheme } = openWindow(async () => null);
  expect(await ask("ui/initialize", { protocolVersion: "2026-01-26" })).toMatchObject({
    result: { hostContext: { theme: "dark", locale: "de", ...MAY_WRITE } },
  });
  tell("ui/notifications/initialized");
  changeTheme();
  expect(posted.at(-1)).toMatchObject({
    method: "ui/notifications/host-context-changed",
    params: { theme: "light" },
  });
});

it("answers reads and changes from Vixi Memory, and opens links", async () => {
  const { ask, request, openLink } = openWindow(async ({ path }) => ({ path }));
  const addresses = ["ui://vixi-memory/api", "ui://nightbook/api", "nightbook://api"];
  for (const uri of addresses.map((address) => `${address}/notes?limit=5`)) {
    expect(await ask("resources/read", { uri })).toMatchObject({
      result: {
        contents: [{ uri, mimeType: "application/json", text: '{"path":"/api/notes?limit=5"}' }],
      },
    });
  }
  const read = { method: "GET", path: "/api/notes?limit=5" };
  const changes = [
    {
      method: "POST",
      path: "/api/marks",
      body: { marks: [{ id: "n1", field: "hidden", on: true }] },
    },
    { method: "PUT", path: "/api/notes/n1", body: { title: "Tea, not coffee", changed: "v1" } },
    { method: "DELETE", path: "/api/sharing/routes/r1?anyway=false", body: null },
  ];
  for (const change of changes) {
    expect(await ask("tools/call", { name: "window", arguments: change })).toMatchObject({
      result: { structuredContent: { path: change.path } },
    });
  }
  expect(request.mock.calls).toEqual([read, read, read, ...changes].map((input) => [input]));
  await ask("ui/open-link", { url: "https://github.com/AradHajari/vixi-memory" });
  expect(openLink).toHaveBeenCalledWith("https://github.com/AradHajari/vixi-memory");
});

it("refuses anything else, and passes on why Vixi Memory could not", async () => {
  const data = { error: "No such folder", help: "Name it", needs: "folder" };
  const { ask, request } = openWindow(async ({ path }) => {
    throw new McpAppHostRefusal({
      message: data.error,
      data,
      isNotFound: path === "/api/notes/n1",
    });
  });
  const refused = { error: { message: "Not available here." } };
  for (const uri of ["file:///etc/passwd", "ui://vixi-memory/card", "ui://other/api/state"])
    expect(await ask("resources/read", { uri })).toMatchObject(refused);
  expect(await ask("tools/call", { name: "forget", arguments: {} })).toMatchObject(refused);
  const patch = { method: "PATCH", path: "/api/notes" };
  expect(await ask("tools/call", { name: "window", arguments: patch })).toMatchObject(refused);
  expect(request).not.toHaveBeenCalled();
  const why = { error: { code: -32000, message: "No such folder", data } };
  expect(await ask("resources/read", { uri: "ui://vixi-memory/api/state" })).toMatchObject(why);
  const gone = { error: { code: -32002, data } };
  expect(await ask("resources/read", { uri: "ui://vixi-memory/api/notes/n1" })).toMatchObject(gone);
  const change = { method: "POST", path: "/api/sharing/join" };
  expect(await ask("tools/call", { name: "window", arguments: change })).toMatchObject(why);
});
