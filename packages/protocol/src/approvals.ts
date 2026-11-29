// Server-side approval sensitivity. The client used to regex the approval text to decide whether Allow needs Face ID /
// Touch ID; the server now decides (payments, merges, releases, signing, deletion, sending money, destructive commands)
// and sets `sensitive` + `kind` on the `approval.request` event. Clients keep their old regex only when the field is
// absent. The python plugin carries the same rules (hermes_plugin/approvals.py `sensitivity`); ../approval-sensitivity.vectors.json
// is the parity suite both run. Keep the patterns to syntax JS and python share (\b, (?!), alternation).

export type ApprovalKind = "payment" | "money" | "merge" | "release" | "signing" | "destructive" | "deletion";
export interface ApprovalSensitivity { sensitive: boolean; kind?: ApprovalKind }
export interface ApprovalFacts { tool?: string | null; command?: string | null; description?: string | null; patternKey?: string | null }

/** First match wins, so the most specific consequence is reported (a force-push is "destructive", not "release"). */
export const APPROVAL_RULES: ReadonlyArray<{ kind: ApprovalKind; patterns: readonly string[] }> = [
  { kind: "payment", patterns: [String.raw`\b(pay|pays|paying|payment|payments|checkout|purchase|purchases|buy|buying|subscribe|stripe)\b`, String.raw`\bplace (an |the |your )?order\b`] },
  { kind: "money", patterns: [String.raw`\b(wire|wire transfer|bank transfer|transfer funds|payout|send money|send \$?\d[\d,.]* ?(usd|eur|cad|gbp|dollars)?|refund)\b`] },
  { kind: "destructive", patterns: [
    String.raw`\bgit (reset --hard|clean -[a-z]*f|push\b.*(--force|-f\b))`, String.raw`\bdrop (table|database|schema)\b`, String.raw`\btruncate (table )?\w`,
    String.raw`\bmkfs\b`, String.raw`\bdd\b.*\bof=`, String.raw`\bshred\b`, String.raw`\bchmod -r\b.*\b777\b`, String.raw`>\s*/dev/(sd|nvme|disk)`,
    String.raw`\b(format|erase|wipe) (the )?(disk|drive|volume|partition)\b`] },
  { kind: "merge", patterns: [String.raw`\bgit merge\b`, String.raw`\bgh pr merge\b`, String.raw`\bmerge (the |this |a )?(pull request|pr|branch)\b`, String.raw`\bmerge\b`] },
  { kind: "release", patterns: [String.raw`\b(release|deploy|deployment|publish|rollout)\b`, String.raw`\bnpm publish\b`, String.raw`\bgit tag\b`, String.raw`\bkubectl (apply|rollout)\b`, String.raw`\bterraform apply\b`] },
  { kind: "signing", patterns: [String.raw`\bsign(ing)?\b(?! (in|up|out|on)\b)`, String.raw`\bsigned\b`, String.raw`\bcodesign\b`, String.raw`\bgpg\b.*--(sign|detach-sign)`, String.raw`\be-?sign\b`, String.raw`\bdocusign\b`, String.raw`\bnotariz`] },
  { kind: "deletion", patterns: [String.raw`\brm\s`, String.raw`\b(delete|deletes|deleting|remove permanently|permanently remove|unlink)\b`, String.raw`\brecursive delete\b`, String.raw`\bcancel\b`, String.raw`\bdeactivate\b`, String.raw`\bclose (the |your )?account\b`] },
];
const COMPILED = APPROVAL_RULES.map((r) => ({ kind: r.kind, res: r.patterns.map((p) => new RegExp(p, "i")) }));

/** Decides from the tool name and the text the user will read. Payment tools are always sensitive. */
export function approvalSensitivity(f: ApprovalFacts): ApprovalSensitivity {
  if (f.tool && /^(request_payment|pay|payment_|payments?\.)/.test(f.tool)) return { sensitive: true, kind: "payment" };
  const text = `${f.patternKey ?? ""} ${f.description ?? ""} ${f.command ?? ""}`;
  for (const r of COMPILED) if (r.res.some((re) => re.test(text))) return { sensitive: true, kind: r.kind };
  return { sensitive: false };
}

// ---------------------------------------------------------------------------------------------- shaping an approval.request
// The server shapes every `approval.request` once (the edge's SSE annotator, and the client for journaled / replayed ones),
// so web, the Capacitor and Mac shells and the Expo app all draw the same card. Pure, idempotent, never throws.

/** Auto-mode keys an approval can be about (mirrors AUTO_ACTIONS in ./index.ts; index.test.ts checks the parity). */
export const APPROVAL_AUTO_KEYS = [
  "quit_close", "submit_forms", "install", "destructive", "send_as_you", "uploads", "payments", "passwords", "protected_apps",
] as const;
export type ApprovalAutoKey = (typeof APPROVAL_AUTO_KEYS)[number];

export const APPROVAL_WHAT_IDS = [
  "deleteAt", "delete", "discardChanges", "forcePush", "deleteBranch", "dropData", "eraseDisk", "install", "uninstall", "upload",
  "runRemoteScript", "stopProcess", "changePermissions", "changeSystemFile", "sendAsYou", "changeInstructions",
] as const;
export type ApprovalWhatId = (typeof APPROVAL_WHAT_IDS)[number];
/** A plain headline for the card, localised by the clients (`app.chat.approval.what.<id>`, `{target}` filled in). */
export interface ApprovalWhat { id: ApprovalWhatId; target?: string }

/** English headlines (the Expo app has no i18n; the web strings live in apps/app-assets/messages/app/*.json). */
export const APPROVAL_WHAT_EN: Readonly<Record<ApprovalWhatId, string>> = {
  deleteAt: "Delete {target}",
  delete: "Delete files",
  discardChanges: "Discard uncommitted changes",
  forcePush: "Overwrite the remote history (force push)",
  deleteBranch: "Delete a git branch",
  dropData: "Delete database data",
  eraseDisk: "Erase a disk or drive",
  install: "Install {target}",
  uninstall: "Uninstall software",
  upload: "Upload to {target}",
  runRemoteScript: "Run a script from the internet",
  stopProcess: "Stop running programs or services",
  changePermissions: "Change file permissions",
  changeSystemFile: "Change a system or sign-in file",
  sendAsYou: "Send a message as you",
  changeInstructions: "Edit {target}",
};

/** The headline text from a template table (APPROVAL_WHAT_EN by default). */
export function approvalWhatText(w: ApprovalWhat, table: Readonly<Record<ApprovalWhatId, string>> = APPROVAL_WHAT_EN): string {
  return (table[w.id] ?? "").replace("{target}", w.target ?? "");
}

const SYNTHETIC = /^<[\w.]+> \(plugin approval rule\)$/;
const AUTO_RULE = /^plugin_rule:vixi_ask:(\w+):/;
/** A Vixi plugin rule with no message hash (`vixi_ask:<key>:<tool>`): one grant covers a whole kind of action, so never "always". */
const UNHASHED_RULE = /^plugin_rule:vixi_ask:\w+:[\w.]+$/;
/** The Auto key of a plugin ask, on the first line of its description (python twin: hermes_plugin/modes.py `parse_ask`). */
const ASK_MARKER = /^\[\[vixi-ask:(\w+)\]\]\r?\n/;
const NOT_IN_AUTO = /\s*Not allowed in Auto yet\.?\s*$/;
/** Upstream's always-ask write guard (tools/file_tools_write_guards.py): AGENTS.md / CLAUDE.md / SOUL.md / .cursorrules and a
 *  project's .hermes config steer future agent behaviour; its card's command is the display `<write to <files>>`. */
const PROTECTED_WRITE = /^write to protected agent-instruction file/i;
const PROTECTED_DISPLAY = /^<write to (.+)>$/;
const PROTECTED_FILES = /file\(s\): (.+?)\. /i;

function homeShort(p: string): string {
  return p.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, "~");
}
function clipTarget(s: string, n = 60): string {
  return s.length <= n ? s : `${s.slice(0, n - 1)}…`;
}
/** Shell words of the first simple command, quotes removed (enough for a headline target; never executed). */
function firstWords(command: string): string[] {
  const head = command.split(/\s*(?:&&|\|\||[;|\n])\s*/)[0] ?? "";
  return (head.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map((w) => w.replace(/^["']|["']$/g, ""));
}
const DELETE_COMMANDS = ["rm", "unlink", "shred", "trash", "srm", "remove-item", "ri", "del", "rmdir", "rd"];
/** Every operand (raw, not shortened) of the delete commands in a shell line, in order. */
function deleteTargets(command: string): string[] {
  const ops: string[] = [];
  for (const part of command.split(/\s*(?:&&|\|\||[;\n])\s*/)) {
    const w = firstWords(part).filter((x) => !/^(sudo|env|exec|nohup|time|command|\w+=.*)$/.test(x));
    const name = (w[0] ?? "").split("/").pop()!.toLowerCase();
    if (!DELETE_COMMANDS.includes(name)) continue;
    ops.push(...w.slice(1).filter((x) => !/^-/.test(x) && !/^\/[sqf]$/i.test(x) && x !== "--"));
  }
  return ops;
}
function deleteTarget(command: string): string | null {
  const first = deleteTargets(command)[0];
  return first ? clipTarget(homeShort(first)) : null;
}
function hostOf(text: string): string | null {
  const m = /https?:\/\/([^/\s'"?:]+)/.exec(text) ?? /(?:^|\s)(?:[\w.-]+@)?([A-Za-z0-9][\w-]*(?:\.[\w-]+)+):\S/.exec(text);
  return m ? m[1]! : null;
}

/**
 * Splits the `[[vixi-ask:<key>]]` marker off a plugin ask's description. The gateway's session authority drops
 * `pattern_key` from approval cards, so the marker is how the Auto key reaches the clients. Only the very first line counts:
 * a forged marker inside the command (after "\n$ ") is never read. ../approval-ask.vectors.json is the parity suite.
 */
export function parseAskDescription(description: string): { key: string | null; body: string } {
  const m = ASK_MARKER.exec(description);
  return m ? { key: m[1]!, body: description.slice(m[0].length) } : { key: null, body: description };
}

/** A plain, localisable headline for an approval (from upstream's description family and the Vixi Auto keys), or null. */
export function approvalWhat(f: { description?: string | null; command?: string | null; autoKey?: string | null }): ApprovalWhat | null {
  const d = (f.description ?? "").trim();
  const c = (f.command ?? "").trim();
  const k = f.autoKey ?? "";
  // A headline stands in for the description, so it is only safe when a real command (or a Vixi Auto key, whose card always
  // carries one) says what will run. A card with only a description ("Send a WhatsApp message as you to Sam: “hi”",
  // "Run JavaScript: …") already names its target and content: keep it, never swap it for a generic line.
  if (!c && !k) return null;
  if (k === "send_as_you") return null;
  // A write to a file that steers future agent behaviour: "Edit AGENTS.md" (the card then says why it waits for the person).
  if (PROTECTED_WRITE.test(d)) {
    const files = (PROTECTED_DISPLAY.exec(c)?.[1] ?? "").trim() || (PROTECTED_FILES.exec(d)?.[1] ?? "").trim();
    return files ? { id: "changeInstructions", target: clipTarget(homeShort(files)) } : null;
  }
  // The cloud browser floor (hermes_plugin/browser_risk.py): the description names the control and the site ("Buy now" on shop.example.com),
  // and the label is page text, so a word in it ("Delete account") must never pick a generic headline.
  if (/\bin the cloud browser\b/i.test(d)) return null;
  if (/pipe remote content|execute remote|script from the internet|process substitution/i.test(d)) return { id: "runRemoteScript" };
  if (k === "uploads" || /^upload\b|exfiltration|via curl\/wget/i.test(d)) {
    const host = hostOf(c) ?? /\bto ([\w.-]+\.[a-z]{2,})\b/i.exec(d)?.[1] ?? null;
    return host ? { id: "upload", target: clipTarget(host) } : null;
  }
  if (/package manager uninstall|^uninstall\b/i.test(d)) return { id: "uninstall" };
  if (k === "install" || /^install\b/i.test(d)) {
    const name = /^install (\S+)/i.exec(d)?.[1];
    return name && name !== "software" && name !== "or" ? { id: "install", target: clipTarget(name, 40) } : null;
  }
  if (/git reset --hard|git clean|uncommitted changes|untracked files/i.test(d)) return { id: "discardChanges" };
  if (/force push|push --force|remote history/i.test(d)) return { id: "forcePush" };
  if (/branch force delete|delete a git branch/i.test(d)) return { id: "deleteBranch" };
  if (/\bsql (drop|truncate|delete)\b|database data|database table|every row of a table/i.test(d)) return { id: "dropData" };
  if (/format (filesystem|drive)|format-volume|\bmkfs\b|disk copy|block device|wipe (disk|free)|clear-disk|diskpart|erase a disk|overwrite a disk/i.test(d))
    return { id: "eraseDisk" };
  if (/\bkill|stop\/restart|stop service|stop-service|stop\/delete service|force-quit|stop every running|container lifecycle/i.test(d))
    return { id: "stopProcess" };
  if (/chmod|chown|icacls|writable|permissions|reset acls/i.test(d)) return { id: "changePermissions" };
  if (/system (config|file)|sign-in file|shell-rc|credential\/ssh|in-place edit|overwrite project env|settings or secrets file/i.test(d))
    return { id: "changeSystemFile" };
  const target = deleteTarget(c);
  if (k === "destructive" || target || /delete|\brm\b|remove-item|recursive|unlink/i.test(d)) {
    if (target && target !== "/" && target !== "~") return { id: "deleteAt", target };
    return /delete|\brm\b|remove-item|recursive|unlink/i.test(d) ? { id: "delete" } : null;
  }
  return null;
}

// ---------------------------------------------------------------------------------------------- hold + biometric (UX-DEV-7)
// Alex's rule (handoff section 6 Q10, answered YES on 2026-11-02): a destructive delete that reaches beyond the cloud
// workspace, and anything destructive on the user's own computer, is approved with a 1 s hold plus Face ID / fingerprint
// (the payments control); a delete that stays inside the cloud workspace stays one tap. Those cards never offer "Always"
// or "Allow for this chat" (either would turn the next delete into a plain tap). The test errs toward the hold: a
// destructive card whose target cannot be read, or that names a path outside the workspace, is a hold card.

/** Where the cloud terminal starts (`terminal.cwd` in config_init.py): relative paths and this folder are "the workspace". */
export const CLOUD_WORKSPACE_ROOT = "/opt/data/workspaces";

const DELETE_WHAT: ReadonlySet<string> = new Set(["deleteAt", "delete", "discardChanges", "forcePush", "deleteBranch", "dropData", "eraseDisk"]);
const FILE_DELETE_COMMANDS = new Set(["rm", "unlink", "shred", "trash", "srm", "remove-item", "ri", "del", "rmdir", "rd"]);
const BENIGN_COMMANDS = new Set(["mkdir", "touch", "echo", "printf", "ls", "pwd", "cat", "head", "tail", "wc", "true"]);
/** The card says the action runs on one of the user's computers: "Run a command on Alex's Mac.", "Write ~/x on <node>." */
const ON_COMPUTER = /(?:^|[\s.])on (?:your (?:computer|mac|pc|laptop|desktop)|the computer|[^.\n]{1,60}(?:'s|’s) (?:mac|pc|laptop|computer)|[^.\n]{1,60}\b(?:mac|macbook|pc|laptop|desktop|computer|node)\b)\s*\.?(?:\s|$)|^computer control\b/i;

function isWorkspacePath(raw: string): boolean {
  const p = raw.trim();
  if (!p || /[$`~\\]/.test(p) || p.split("/").includes("..")) return false;
  if (p.startsWith("/")) return p === CLOUD_WORKSPACE_ROOT || p.startsWith(`${CLOUD_WORKSPACE_ROOT}/`);
  return true; // relative to the terminal's working directory = inside the workspace
}

/** Every operand of the file-delete commands in a shell line, or null if the line has anything else that could reach further. */
function deleteOperands(command: string): string[] | null {
  const ops: string[] = [];
  for (const part of command.split(/\s*(?:&&|\|\||[;\n])\s*/).filter(Boolean)) {
    if (/[|<>`]|\$\(/.test(part)) return null;
    const w = (part.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map((x) => x.replace(/^["']|["']$/g, ""));
    if (!w.length || w.some((x) => /^(sudo|su|env|exec|xargs|find|eval|sh|bash|zsh)$/.test(x))) return null;
    const head = (w[0] ?? "").split("/").pop()!.toLowerCase();
    if (BENIGN_COMMANDS.has(head)) continue; // makes or reads something in place; it cannot widen what the deletes reach (no cd, no wrappers)
    if (!FILE_DELETE_COMMANDS.has(head)) return null;
    for (const x of w.slice(1)) if (!/^-/.test(x) && !/^\/[sqf]$/i.test(x)) ops.push(x);
  }
  return ops.length ? ops : null;
}

export interface ApprovalHoldFacts {
  kind?: string | null; autoKey?: string | null; what?: { id: string } | null; command?: string | null; description?: string | null;
}

/** True when Allow on this approval needs the hold + biometric control (see the block comment above). Pure. */
export function approvalNeedsHold(f: ApprovalHoldFacts): boolean {
  const description = f.description ?? "";
  const command = f.command ?? "";
  const destructive = f.kind === "destructive" || f.autoKey === "destructive" || (!!f.what && DELETE_WHAT.has(f.what.id))
    || (f.kind === "deletion" && /\b(rm|rmdir|unlink|del)\b|recursive delete|delete|remove/i.test(`${command} ${description}`));
  if (!destructive) return false;
  if (ON_COMPUTER.test(description.split("\n$ ")[0] ?? description)) return true;
  const ops = deleteOperands(command);
  return !(ops && ops.every(isWorkspacePath));
}

/**
 * Shapes one `approval.request` payload (snake_case, as the gateway sends it):
 * 1. a plugin card's synthetic command (`<terminal> (plugin approval rule)`) is replaced by the real one, which the
 *    plugin puts after the first "\n$ " of the description;
 * 2. `sensitive` / `kind` are set when absent (approvalSensitivity);
 * 3. `auto_key` is set for a Vixi Auto-mode card (the description's `[[vixi-ask:<key>]]` marker, or `pattern_key`
 *    `plugin_rule:vixi_ask:<key>:…` where the gateway still passes it; key in the Auto keys), and `ask_key` for any marked Vixi ask
 *    (including the Ask-every-time ones); the marker line is removed from the description;
 * 4. "always" is dropped from `choices` for sensitive cards, Vixi asks and any unhashed Vixi rule (a permanent
 *    grant would silence the pattern in every chat and mode; Auto cards offer "Allow in Auto from now on" instead);
 *    on an Auto-mode card the description's trailing "Not allowed in Auto yet." goes (the card shows its own note);
 * 5. `what` is the plain headline (approvalWhat);
 * 6. `hold` = true when Allow needs the hold + biometric control (approvalNeedsHold); "session" and "always" are dropped then.
 */
export function shapeApprovalRequest(o: Record<string, unknown>): Record<string, unknown> {
  try {
    const out: Record<string, unknown> = { ...o };
    let command = typeof o.command === "string" ? o.command : "";
    const asked = parseAskDescription(typeof o.description === "string" ? o.description : "");
    let description = asked.body;
    if (asked.key) out.description = description;
    if (SYNTHETIC.test(command)) {
      const i = description.indexOf("\n$ ");
      command = i >= 0 ? description.slice(i + 3) : "";
      if (i >= 0) description = description.slice(0, i);
      out.command = command;
      out.description = description;
    }
    const patternKey = typeof o.pattern_key === "string" ? o.pattern_key : "";
    if (typeof out.sensitive !== "boolean") {
      const r = approvalSensitivity({ command, description, patternKey, tool: typeof o.tool_name === "string" ? o.tool_name : null });
      out.sensitive = r.sensitive;
      if (r.kind) out.kind = r.kind;
    }
    const isAutoKey = (k: string | undefined): k is string => !!k && (APPROVAL_AUTO_KEYS as readonly string[]).includes(k);
    const fromRule = AUTO_RULE.exec(patternKey)?.[1];
    const autoKey = isAutoKey(fromRule) ? fromRule : isAutoKey(asked.key ?? undefined) ? asked.key : typeof o.auto_key === "string" ? o.auto_key : null;
    const askKey = asked.key ?? (typeof o.ask_key === "string" ? o.ask_key : null);
    if (askKey) out.ask_key = askKey;
    if (autoKey) {
      out.auto_key = autoKey;
      description = description.replace(NOT_IN_AUTO, "");
      out.description = description;
    }
    if (Array.isArray(o.choices) && (out.sensitive === true || autoKey || askKey || UNHASHED_RULE.test(patternKey)))
      out.choices = o.choices.filter((c) => c !== "always");
    // A helper's card (docs/SWARM.md §14.1): the headline comes from the description the helper asked
    // (`swarm.raw_description`), never from its label, so words of its goal ("Delete old logs") cannot pick one.
    // Python twin: hermes_plugin/modes.py `card_what` (approval-what.vectors.json).
    const raw = o.swarm && typeof o.swarm === "object" ? (o.swarm as Record<string, unknown>).raw_description : undefined;
    const what = typeof raw === "string"
      ? ((shapeApprovalRequest({ ...o, description: raw, swarm: undefined, what: undefined, hold: undefined }).what as ApprovalWhat | undefined) ?? null)
      : approvalWhat({ description, command, autoKey });
    // Upstream words every rm of an absolute path "delete in root path", /tmp/x included (UX-CHAT-9). The headline already names
    // the real target; the description (hover text, activity logs, any other reader) must not say "root" unless the root
    // itself is among the things deleted.
    if (what?.id === "deleteAt" && /^delete in root path$/i.test(description.trim())) {
      const ops = deleteTargets(command);
      if (ops.length && !ops.some((x) => /^\/\*?$/.test(x))) {
        description = /(?:^|\s)-[a-zA-Z]*[rR]|--recursive\b/.test(command) ? "recursive delete" : "delete files";
        out.description = description;
      }
    }
    if (what) out.what = what;
    else delete out.what;
    // Hold + biometric (UX-DEV-7). A producer's own `hold` wins, so the shaping stays idempotent.
    if (typeof o.hold !== "boolean") {
      const hold = approvalNeedsHold({ kind: typeof out.kind === "string" ? out.kind : null, autoKey, what, command, description });
      if (hold) out.hold = true; else delete out.hold;
    }
    if (out.hold === true && Array.isArray(out.choices)) out.choices = out.choices.filter((c) => c !== "always" && c !== "session");
    return out;
  } catch {
    return o;
  }
}
