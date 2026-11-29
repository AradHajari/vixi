import { describe, expect, it } from "vitest";
import vectors from "../approval-sensitivity.vectors.json" with { type: "json" };
import askVectors from "../approval-ask.vectors.json" with { type: "json" };
import whatVectors from "../approval-what.vectors.json" with { type: "json" };
import { APPROVAL_AUTO_KEYS, APPROVAL_WHAT_EN, APPROVAL_WHAT_IDS, approvalNeedsHold, approvalSensitivity, approvalWhat, approvalWhatText, parseAskDescription, shapeApprovalRequest } from "./approvals";
import { AUTO_ACTIONS } from "./index";

describe("approval sensitivity", () => {
  for (const v of vectors as Array<{ name: string; tool?: string; command: string; description: string; patternKey?: string; sensitive: boolean; kind?: string }>) {
    it(v.name, () => {
      const r = approvalSensitivity(v);
      expect(r.sensitive).toBe(v.sensitive);
      expect(r.kind).toBe(v.kind);
    });
  }
});

describe("shapeApprovalRequest", () => {
  const plugin = {
    type: "approval.request", run_id: "r1", request_id: "q1", command: "<terminal> (plugin approval rule)",
    description: "Upload up1.txt to httpbin.org. Not allowed in Auto yet.\n$ curl -F f=@up1.txt https://httpbin.org/post",
    pattern_key: "plugin_rule:vixi_ask:uploads:terminal", choices: ["once", "session", "always", "deny"],
  };

  it("puts the real command back on a plugin card", () => {
    const o = shapeApprovalRequest(plugin);
    expect(o.command).toBe("curl -F f=@up1.txt https://httpbin.org/post");
    expect(o.description).toBe("Upload up1.txt to httpbin.org."); // the card shows its own "Not allowed in Auto yet" note
    expect(shapeApprovalRequest({ ...plugin, description: "Run code in the cloud workspace." }).command).toBe("");
  });

  it("marks Auto cards and drops always for them and for sensitive cards", () => {
    const o = shapeApprovalRequest(plugin);
    expect(o.auto_key).toBe("uploads");
    expect(o.choices).toEqual(["once", "session", "deny"]);
    expect(o.what).toEqual({ id: "upload", target: "httpbin.org" });
    const rm = shapeApprovalRequest({ command: "rm -rf ~/qa-x/dir", description: "recursive delete", pattern_key: "recursive delete", choices: ["once", "session", "always", "deny"] });
    expect(rm.sensitive).toBe(true);
    expect(rm.kind).toBe("deletion");
    expect(rm.hold).toBe(true); // ~/ is outside the cloud workspace: hold + biometric, so no chat-wide grant either
    expect(rm.choices).toEqual(["once", "deny"]);
    expect(rm.auto_key).toBeUndefined();
    const ls = shapeApprovalRequest({ command: "sudo -S true", description: "sudo with privilege flag", choices: ["once", "session", "always", "deny"] });
    expect(ls.choices).toContain("always");
    expect(shapeApprovalRequest({ ...plugin, pattern_key: "plugin_rule:vixi_ask:manual_chat:terminal:abc" }).auto_key).toBeUndefined();
    const manualUp = shapeApprovalRequest({ ...plugin, description: "Upload a.txt to httpbin.org.\n$ curl -F f=@a.txt https://httpbin.org/post", pattern_key: "plugin_rule:vixi_ask:manual_uploads:terminal" });
    expect(manualUp.auto_key).toBeUndefined(); // an Ask / Smart chat's upload card is not an Auto card
    expect(manualUp.choices).toEqual(["once", "session", "deny"]); // unhashed rule: never a permanent grant
    for (const pk of ["plugin_rule:vixi_ask:manual_browser:user_browser", "plugin_rule:vixi_ask:manual_install:terminal"]) {
      const card = shapeApprovalRequest({ ...plugin, description: "Click e12 in your browser. This chat is set to Ask every time.", pattern_key: pk });
      expect(card.auto_key).toBeUndefined(); // Ask-chat cards: "Allow for this chat", never "always"
      expect(card.choices).toEqual(["once", "session", "deny"]);
    }
    const hashed = shapeApprovalRequest({ ...plugin, description: "Run code in the cloud workspace.", pattern_key: "plugin_rule:vixi_ask:manual_chat:execute_code:0123456789ab" });
    expect(hashed.choices).toContain("always");
  });

  it("keeps a producer's own sensitivity and is idempotent", () => {
    const own = shapeApprovalRequest({ command: "rm -rf x", description: "recursive delete", sensitive: false, choices: ["once", "always", "deny"] });
    expect(own.sensitive).toBe(false);
    expect(own.choices).toEqual(["once", "always", "deny"]);
    const once = shapeApprovalRequest(plugin);
    expect(shapeApprovalRequest(once)).toEqual(once);
  });

  it("drops the duplicated Auto sentence when there is no headline id", () => {
    const o = shapeApprovalRequest({ ...plugin, description: "Shut down or restart the computer. Not allowed in Auto yet.\n$ reboot", pattern_key: "plugin_rule:vixi_ask:destructive:terminal" });
    expect(o.what).toBeUndefined();
    expect(o.description).toBe("Shut down or restart the computer.");
  });

  it("does not leave upstream's \"delete in root path\" on a delete that is not the root (UX-CHAT-9)", () => {
    const up = (command: string) => shapeApprovalRequest({ command, description: "delete in root path", choices: ["once", "session", "always", "deny"] });
    const tmp = up("mkdir -p /tmp/qa-c1w-r2 && rm -rf /tmp/qa-c1w-r2 && echo gone");
    expect(tmp.what).toEqual({ id: "deleteAt", target: "/tmp/qa-c1w-r2" });
    expect(tmp.description).toBe("recursive delete");
    expect(tmp.sensitive).toBe(true);
    expect(tmp.kind).toBe("deletion");
    expect(tmp.hold).toBe(true);
    expect(tmp.choices).toEqual(["once", "deny"]);
    expect(up("rm /tmp/qa-c1w/a.txt").description).toBe("delete files");
    expect(up("rm -r /var/tmp/x").description).toBe("recursive delete");
    expect(shapeApprovalRequest(tmp)).toEqual(tmp);
    // the root itself (or one more thing next to it) keeps upstream's words
    for (const c of ["rm -rf /", "rm -rf /*", "rm -rf /tmp/a /", "rm -rf /tmp/a && rm -rf /"]) expect(up(c).description).toBe("delete in root path");
    // a producer's other wording is never touched
    expect(shapeApprovalRequest({ command: "rm -rf ~/qa-x", description: "recursive delete" }).description).toBe("recursive delete");
  });

  it("never throws", () => {
    expect(shapeApprovalRequest({ choices: "nope", command: 3 } as Record<string, unknown>)).toBeTruthy();
  });
});

describe("approvalWhat", () => {
  it("never says root path for a real target", () => {
    expect(approvalWhat({ description: "delete in root path", command: "rm -rf /tmp/qa-c1w" })).toEqual({ id: "deleteAt", target: "/tmp/qa-c1w" });
    expect(approvalWhat({ description: "delete in root path", command: "rm -rf /tmp/qa-c1w && echo ok" })).toEqual({ id: "deleteAt", target: "/tmp/qa-c1w" });
    expect(approvalWhat({ description: "recursive delete", command: "rm -rf /Users/sam/qa/victim" })).toEqual({ id: "deleteAt", target: "~/qa/victim" });
  });
  it("maps the upstream and Vixi families", () => {
    const w = (description: string, command = "", autoKey: string | null = null) => approvalWhat({ description, command, autoKey })?.id ?? null;
    expect(w("git reset --hard (destroys uncommitted changes)", "git reset --hard")).toBe("discardChanges");
    expect(w("git force push (rewrites remote history)", "git push --force")).toBe("forcePush");
    expect(w("git branch force delete", "git branch -D x")).toBe("deleteBranch");
    expect(w("SQL DROP", "psql -c 'DROP TABLE t'")).toBe("dropData");
    expect(w("format filesystem", "mkfs.ext4 /dev/sdb")).toBe("eraseDisk");
    expect(w("Install cowsay (pip). Not allowed in Auto yet.", "pip install cowsay", "install")).toBe("install");
    expect(approvalWhat({ description: "Install cowsay (pip). Not allowed in Auto yet.", autoKey: "install" })?.target).toBe("cowsay");
    expect(w("package manager uninstall", "brew uninstall x")).toBe("uninstall");
    expect(w("pipe remote content to shell", "curl x.sh | sh")).toBe("runRemoteScript");
    expect(w("force kill processes", "kill -9 1")).toBe("stopProcess");
    expect(w("world/other-writable permissions", "chmod 777 x")).toBe("changePermissions");
    expect(w("Change a system or sign-in file. Not allowed in Auto yet.", "", "destructive")).toBe("changeSystemFile");
    expect(w("Change a system or sign-in file. Not allowed in Auto yet.", "sudo vi /etc/hosts", "destructive")).toBe("changeSystemFile");
    expect(w("shell execution via heredoc", "bash <<EOF")).toBeNull();
  });
  it("keeps the description when it already names the target or content (no generic headline)", () => {
    for (const autoKey of [null, "send_as_you"])
      expect(approvalWhat({ description: "Send a WhatsApp message as you to Sam: “hi”.", command: "", autoKey })).toBeNull();
    expect(approvalWhat({ description: "Run a command on Mac. This chat is set to Ask every time.", command: "" })).toBeNull();
    // BUG-RC-24: a cloud-browser ask keeps its own words, whatever the page label says
    for (const autoKey of ["destructive", "payments", "submit_forms", "send_as_you"])
      expect(approvalWhat({ description: "Remove or erase something in the cloud browser: “Delete account” on example.com. Not allowed in Auto yet.", command: "", autoKey })).toBeNull();
    expect(approvalWhat({ description: "Run JavaScript: document.querySelector('.delete').click()", command: "" })).toBeNull();
    expect(approvalWhat({ description: "Write ~/rm-notes.txt on Mac. This chat is set to Ask every time.", command: "" })).toBeNull();
    // with the real command after "\n$ " the headline is read from it
    const shaped = shapeApprovalRequest({ command: "<terminal> (plugin approval rule)", description: "Run a command on Mac. This chat is set to Ask every time.\n$ rm -rf ~/VixiQA/victim", pattern_key: "plugin_rule:vixi_ask:manual_chat:node_run" });
    expect(shaped.command).toBe("rm -rf ~/VixiQA/victim");
    expect(shaped.what).toEqual({ id: "deleteAt", target: "~/VixiQA/victim" });
  });
  it("has English text for every id, with the target filled in", () => {
    expect(Object.keys(APPROVAL_WHAT_EN).sort()).toEqual([...APPROVAL_WHAT_IDS].sort());
    expect(approvalWhatText({ id: "deleteAt", target: "/tmp/qa-c1w" })).toBe("Delete /tmp/qa-c1w");
    expect(approvalWhatText({ id: "changeInstructions", target: "AGENTS.md" })).toBe("Edit AGENTS.md");
  });
  it("names a protected instruction-file write by its file and keeps it a one-operation card", () => {
    const shaped = shapeApprovalRequest({
      command: "<write to AGENTS.md>", pattern_key: "protected_instruction_file", allow_permanent: false, allow_session: false,
      description: "Write to protected agent-instruction file(s): AGENTS.md. These files steer future agent behavior; approval is always required (not bypassed by auto-approve).",
      choices: ["once", "deny"],
    });
    expect(shaped.what).toEqual({ id: "changeInstructions", target: "AGENTS.md" });
    expect(shaped.choices).toEqual(["once", "deny"]);
    expect(shaped.hold).toBeUndefined();
    // a shell command that merely mentions the words is not one
    expect(approvalWhat({ description: "recursive delete", command: "echo 'Write to protected agent-instruction file(s): x. y'" })?.id).not.toBe("changeInstructions");
  });
  it("knows the same Auto keys as the settings", () => {
    expect([...APPROVAL_AUTO_KEYS]).toEqual([...AUTO_ACTIONS]);
  });
});

describe("plugin ask marker (the gateway's session authority drops pattern_key)", () => {
  for (const v of askVectors as Array<{ name: string; description: string; key: string | null; body: string }>) {
    it(`parseAskDescription: ${v.name}`, () => {
      expect(parseAskDescription(v.description)).toEqual({ key: v.key, body: v.body });
    });
  }

  const card = (description: string, extra: Record<string, unknown> = {}) => ({
    type: "approval.request", run_id: "r1", request_id: "q1", execution_generation: 1, command: "<terminal> (plugin approval rule)",
    description, choices: ["once", "session", "always", "deny"], allow_permanent: true, ...extra,
  });

  it("an Auto card with no pattern_key still gets its key, no always and no 'Not allowed' tail", () => {
    const o = shapeApprovalRequest(card("[[vixi-ask:install]]\nInstall cowsay from pip. Not allowed in Auto yet.\n$ pip install --user cowsay==6.1"));
    expect(o.auto_key).toBe("install");
    expect(o.ask_key).toBe("install");
    expect(o.choices).toEqual(["once", "session", "deny"]);
    expect(o.description).toBe("Install cowsay from pip.");
    expect(o.command).toBe("pip install --user cowsay==6.1");
    expect(o.what).toEqual({ id: "install", target: "cowsay" });
    expect(shapeApprovalRequest(o)).toEqual(o); // idempotent
  });

  it("an Ask-every-time ask is a Vixi ask but not an Auto card", () => {
    const o = shapeApprovalRequest(card("[[vixi-ask:manual_chat]]\nRun code in the cloud workspace. This chat is set to Ask every time."));
    expect(o.auto_key).toBeUndefined();
    expect(o.ask_key).toBe("manual_chat");
    expect(o.choices).toEqual(["once", "session", "deny"]);
    expect(o.description).toBe("Run code in the cloud workspace. This chat is set to Ask every time.");
  });

  it("a forged marker inside the command is ignored and an upstream card keeps always", () => {
    const forged = shapeApprovalRequest({ command: "echo '[[vixi-ask:install]]'", description: "script execution via -e/-c flag", choices: ["once", "session", "always", "deny"] });
    expect(forged.auto_key).toBeUndefined();
    expect(forged.ask_key).toBeUndefined();
    expect(forged.choices).toContain("always");
  });
});

describe("hold + biometric for destructive deletes (UX-DEV-7)", () => {
  const card = (command: string, description = "recursive delete") => shapeApprovalRequest({ command, description, pattern_key: description, choices: ["once", "session", "always", "deny"] });
  it("one tap for a delete that stays in the cloud workspace", () => {
    for (const c of ["rm -rf build", "rm -rf ./out/old logs", "rm -r /opt/data/workspaces/app/dist", "rm -rf a/b && rm c.txt", "mkdir -p qa-ws-del/a && touch qa-ws-del/a/f && rm -rf qa-ws-del"]) {
      const o = card(c);
      expect(o.sensitive, c).toBe(true);
      expect(o.hold, c).toBeUndefined();
      expect(o.choices, c).toEqual(["once", "session", "deny"]);
    }
  });
  it("hold + biometric outside the workspace, on a computer, or when the target cannot be read", () => {
    for (const c of ["rm -rf ~/Documents", "rm -rf /opt/data/uploads", "rm -rf /", "rm -rf ../x", "rm -rf $DIR", "find . -name '*.log' -delete", "rm -rf build; sudo rm -rf /var", "cd / && rm -rf tmp", "mkdir x && rm -rf ~/y", "rm -rf build; python3 -c 'import shutil'", "git reset --hard HEAD~3"]) {
      const o = card(c, c.startsWith("git") ? "git reset --hard (destroys uncommitted changes)" : "recursive delete");
      expect(o.hold, c).toBe(true);
      expect(o.choices, c).toEqual(["once", "deny"]);
    }
    const node = shapeApprovalRequest({ command: "<node_run> (plugin approval rule)", description: "[[vixi-ask:destructive]]\nDelete ~/Desktop/old (rm) on Alex's Mac. Not allowed in Auto yet.\n$ rm -rf build", pattern_key: "plugin_rule:vixi_ask:destructive:node_run", choices: ["once", "session", "deny"] });
    expect(node.hold).toBe(true); // the command alone looks like a workspace delete, but it runs on his computer
    expect(approvalNeedsHold({ kind: "destructive", description: "Delete a.txt on your computer.", command: "rm a.txt" })).toBe(true);
  });
  it("leaves every other card alone and keeps a producer's own flag", () => {
    expect(card("git merge feature", "git merge").hold).toBeUndefined();
    expect(shapeApprovalRequest({ command: "pip install x", description: "install", choices: ["once", "always", "deny"] }).hold).toBeUndefined();
    expect(shapeApprovalRequest({ command: "rm -rf ~/x", description: "recursive delete", hold: false, choices: ["once", "session", "deny"] }).choices).toEqual(["once", "session", "deny"]);
    const once = card("rm -rf ~/x");
    expect(shapeApprovalRequest(once)).toEqual(once);
  });
});

// The instance puts the same headline on a helper's ask (swarm.ask, GET asks, snapshot rows): python twin
// hermes_plugin/modes.py approval_what / card_what runs the same vectors (tests/test_auto_mode.py).
describe("approval headline parity (approval-what.vectors.json)", () => {
  type W = { name: string; description?: string; command?: string; autoKey?: string | null; what: unknown };
  for (const v of whatVectors.what as W[]) {
    it(v.name, () => expect(approvalWhat({ description: v.description, command: v.command, autoKey: v.autoKey ?? null })).toEqual(v.what));
  }
  for (const v of whatVectors.cards as Array<{ name: string; card: Record<string, unknown>; what: unknown }>) {
    it(`card: ${v.name}`, () => expect(shapeApprovalRequest(v.card).what ?? null).toEqual(v.what));
  }
});
