import { McpAppHostRefusal } from "@t3tools/client-runtime/mcp-apps";
import type { NightbookRequest } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import { makeNightbookHost } from "./nightbookHost";

/** The window's side: it asks, and gets what the host posts back. */
function openWindow(answer: (input: NightbookRequest) => Promise<unknown>) {
  const posted: Array<Record<string, unknown>> = [];
  const request = vi.fn(answer);
  const openLink = vi.fn(async (_url: string) => {});
  let theme: "light" | "dark" = "dark";
  const host = makeNightbookHost({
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
      nightbook: { write: true },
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
    result: { hostContext: { theme: "dark", locale: "de", nightbook: { write: true } } },
  });
  tell("ui/notifications/initialized");
  changeTheme();
  expect(posted.at(-1)).toMatchObject({
    method: "ui/notifications/host-context-changed",
    params: { theme: "light" },
  });
});

it("answers reads and changes from Nightbook, and opens links", async () => {
  const { ask, request, openLink } = openWindow(async ({ path }) => ({ path }));
  for (const uri of ["nightbook://api/notes?limit=5", "ui://nightbook/api/notes?limit=5"]) {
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
  expect(request.mock.calls).toEqual([read, read, ...changes].map((input) => [input]));
  await ask("ui/open-link", { url: "https://github.com/AradHajari/nightbook" });
  expect(openLink).toHaveBeenCalledWith("https://github.com/AradHajari/nightbook");
});

it("refuses anything else, and passes on why Nightbook could not", async () => {
  const data = { error: "No such folder", help: "Name it", needs: "folder" };
  const { ask, request } = openWindow(async ({ path }) => {
    throw new McpAppHostRefusal({
      message: data.error,
      data,
      isNotFound: path === "/api/notes/n1",
    });
  });
  const refused = { error: { message: "Not available here." } };
  expect(await ask("resources/read", { uri: "file:///etc/passwd" })).toMatchObject(refused);
  expect(await ask("tools/call", { name: "forget", arguments: {} })).toMatchObject(refused);
  const patch = { method: "PATCH", path: "/api/notes" };
  expect(await ask("tools/call", { name: "window", arguments: patch })).toMatchObject(refused);
  expect(request).not.toHaveBeenCalled();
  const why = { error: { code: -32000, message: "No such folder", data } };
  expect(await ask("resources/read", { uri: "nightbook://api/state" })).toMatchObject(why);
  const gone = { error: { code: -32002, data } };
  expect(await ask("resources/read", { uri: "nightbook://api/notes/n1" })).toMatchObject(gone);
  const change = { method: "POST", path: "/api/sharing/join" };
  expect(await ask("tools/call", { name: "window", arguments: change })).toMatchObject(why);
});
