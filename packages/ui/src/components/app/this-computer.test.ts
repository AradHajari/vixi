import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { I18nProvider } from "../i18n/provider";
import messages from "../../../../../apps/app-assets/messages/app/en.json";
import { mockHost } from "../../platform/host";
import { FolderList, folderName, ThisComputerCard, withFolder } from "./this-computer";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const render = (el: (p: any) => ReturnType<typeof FolderList> | null, props: Record<string, unknown>) =>
  renderToStaticMarkup(createElement(I18nProvider, { locale: "en", messages, children: createElement(el, props) }));
const noop = () => {};

describe("This computer → Folders Vixi may use", () => {
  it("shows the screen the node's no_workspaces error names (the Add a folder button), with an empty state", () => {
    const html = render(FolderList, { folders: [], busy: false, onAdd: noop, onSet: noop, onRemove: noop });
    expect(html).toContain("Add a folder");
    expect(html).toContain("this-computer-no-folders");
    expect(html).not.toContain("app.settings");   // English fallback, never a raw key
  });
  it("lists folders by name with their path and a switch per folder", () => {
    const html = render(FolderList, { folders: [{ path: "/Users/a/Projects/", enabled: true }, { path: "C:\\Work", enabled: false }], busy: false, onAdd: noop, onSet: noop, onRemove: noop });
    expect(html).toContain("Projects");
    expect(html).toContain("/Users/a/Projects/");
    expect(html.match(/role="switch"/g)?.length).toBe(2);
    expect(html).toContain('aria-checked="false"');
  });
  it("only renders where the host can manage folders", () => {
    expect(render(ThisComputerCard, { host: mockHost() })).toBe("");
    const host = mockHost({ thisComputer: { folders: async () => [], add: async () => null, set: async () => {}, remove: async () => {}, launchAtLogin: { get: async () => true, set: async () => {} } } });
    const html = render(ThisComputerCard, { host });
    expect(html).toContain("Folders Vixi may use");
    expect(html).toContain("Launch at login");
  });
  it("helpers", () => {
    expect(folderName("/a/b/c/")).toBe("c");
    expect(folderName("C:\\x\\Work")).toBe("Work");
    expect(withFolder([{ path: "/a", enabled: false }], { path: "/a", enabled: true })).toEqual([{ path: "/a", enabled: true }]);
    expect(withFolder([{ path: "/a", enabled: true }], { path: "/b", enabled: true })).toHaveLength(2);
  });
});
