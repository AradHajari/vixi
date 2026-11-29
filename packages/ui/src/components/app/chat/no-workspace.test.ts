// Regression (owner, 2026-11-25): a sandbox/"no folder allowed" denial only told the person in prose to find Settings
// themselves. The real fix is a one-click action; this covers the detection the button's visibility depends on.
import { describe, expect, it } from "vitest";
import { isNoWorkspaceError } from "./terminal-card";

describe("isNoWorkspaceError", () => {
  it("recognizes every wording the node's ToolError uses", () => {
    expect(isNoWorkspaceError("no folder is allowed for Vixi on this computer yet: the user adds one in Vixi AI > Settings")).toBe(true);
    expect(isNoWorkspaceError("no folders are allowed on this computer yet. On that computer, open Vixi AI, go to This computer and choose Add a folder")).toBe(true);
    expect(isNoWorkspaceError("this computer has no folder settings")).toBe(true);
    expect(isNoWorkspaceError("'/Users/a/secret' is outside the allowed workspaces")).toBe(true);
    expect(isNoWorkspaceError("cwd '/etc' is outside the allowed workspaces")).toBe(true);
  });
  it("never fires for an unrelated failure", () => {
    expect(isNoWorkspaceError("")).toBe(false);
    expect(isNoWorkspaceError("command not found: foo")).toBe(false);
    expect(isNoWorkspaceError("Operation not permitted")).toBe(false);
  });
});
