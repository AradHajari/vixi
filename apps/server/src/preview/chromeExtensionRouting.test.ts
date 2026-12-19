import { describe, expect, it } from "@effect/vitest";
import type { BrowserExtensionDevice } from "@t3tools/contracts";

import { parseExtensionMessage, resolveExtensionTarget } from "./chromeExtensionRouting.ts";

const device = (
  deviceId: string,
  online: boolean,
  tabs: BrowserExtensionDevice["tabs"] = [],
): BrowserExtensionDevice => ({
  deviceId,
  label: `${deviceId} laptop`,
  browser: "chrome",
  online,
  pairedAt: "2026-01-01T00:00:00.000Z",
  tabs,
});
const tab = (tabId: number, url: string, title = "") => ({ tabId, url, title, active: false });

describe("resolveExtensionTarget", () => {
  const work = device("work", true, [tab(1, "https://mail.example.com", "Inbox")]);
  const home = device("home", true, [tab(7, "https://bank.example.com", "Bank")]);
  const offline = device("old", false);
  const devices = [work, home, offline];

  it.each([
    ["no default → built-in", { defaultDeviceId: null }, { _tag: "none" }],
    ["default offline → built-in", { defaultDeviceId: "old" }, { _tag: "none" }],
    ["default online", { defaultDeviceId: "work" }, { _tag: "device", deviceId: "work" }],
    [
      "tab found on default stays on default",
      { defaultDeviceId: "work", requestedTab: "inbox" },
      { _tag: "device", deviceId: "work", tabId: 1 },
    ],
    [
      "tab missing on default searches other online devices",
      { defaultDeviceId: "work", requestedTab: "bank.example" },
      { _tag: "device", deviceId: "home", tabId: 7 },
    ],
    [
      "tab nowhere stays on default",
      { defaultDeviceId: "work", requestedTab: "nowhere" },
      { _tag: "device", deviceId: "work" },
    ],
    [
      "a numeric tab matches by id, never by digits in another tab's URL",
      {
        defaultDeviceId: "work",
        requestedTab: "7",
        devices: [device("work", true, [tab(1, "https://x.test/7")]), home],
      },
      { _tag: "device", deviceId: "home", tabId: 7 },
    ],
    [
      "explicit device by label wins over default",
      { defaultDeviceId: "work", requestedDeviceId: "HOME LAPTOP" },
      { _tag: "device", deviceId: "home" },
    ],
    [
      "explicit offline device is an error, never a fallback",
      { defaultDeviceId: "work", requestedDeviceId: "old" },
      { _tag: "offline", deviceId: "old", label: "old laptop" },
    ],
    [
      "explicit unknown device",
      { defaultDeviceId: "work", requestedDeviceId: "nope" },
      { _tag: "unknown", requested: "nope" },
    ],
  ] as const)("%s", (_name, input, expected) => {
    expect(resolveExtensionTarget({ devices, ...input })).toEqual(expected);
  });
});

describe("parseExtensionMessage", () => {
  it("classifies requests, notifications, results and errors", () => {
    expect(
      parseExtensionMessage(
        JSON.stringify({ jsonrpc: "2.0", id: 1, method: "node.register", params: { label: "x" } }),
      ),
    ).toEqual({ _tag: "register", id: 1, params: { label: "x" } });
    expect(
      parseExtensionMessage(
        JSON.stringify({ jsonrpc: "2.0", method: "tabs.update", params: { tabs: [1] } }),
      ),
    ).toEqual({ _tag: "tabs", tabs: [1] });
    expect(
      parseExtensionMessage(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 4,
          result: { call_id: "c", ok: false, result: { code: "covered", message: "m" } },
        }),
      ),
    ).toMatchObject({
      _tag: "response",
      id: 4,
      result: { ok: false, result: { code: "covered", message: "m" } },
    });
    expect(
      parseExtensionMessage(
        JSON.stringify({ jsonrpc: "2.0", id: 5, error: { code: -1, message: "bad" } }),
      ),
    ).toEqual({
      _tag: "response",
      id: 5,
      result: { ok: false, result: { code: "-1", message: "bad" } },
    });
    expect(parseExtensionMessage("not json")).toEqual({ _tag: "ignored" });
  });
});
