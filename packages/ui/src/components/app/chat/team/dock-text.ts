// The words of the helper tray (dock-detail.tsx, team-row.tsx): pure and tested (dock-text.test.ts).
//   cleanHelperTitle   "claude-code: The user requested to use Claude Code to implement is_even(n)..." -> "Claude Code · Implement is_even(n)"
//   splitChanges       a helper's summary without the pasted `git diff --stat`, plus the files and counts it listed
//   stepPhrase         the live step in plain words ("Editing is_even.py", "Running tests")
// The server writes titles the same way when a helper starts (hermes_plugin/factory.py clean_title); this twin cleans the
// rows stored before that and every ordinary helper's model-written goal.

const AGENTS: Record<string, string> = {
  "claude-code": "Claude Code", claude_code: "Claude Code", claudecode: "Claude Code", claude: "Claude Code",
  codex: "Codex", opencode: "OpenCode", cursor: "Cursor", antigravity: "Antigravity", gemini: "Gemini CLI",
};
const AGENT_PREFIX = /^(claude[\s_-]?code|codex|opencode|cursor|antigravity|gemini(?:[\s_-]?cli)?)\s*[:·\-–—]\s*/i;
const USER_LEAD = /^(?:(?:the\s+)?user\s+(?:has\s+)?(?:requested|wants|asked|would\s+like|needs|said)(?:\s+(?:me|you|us))?(?:\s+to)?\s*[:,]?\s*|(?:please|kindly)\s+|(?:i\s+(?:will|'ll|am\s+going\s+to)|let['’]?s)\s+)/i;
const USE_AGENT = /^(?:(?:use|using|have|ask|get|let|run|delegate\s+(?:this\s+)?to)\s+)?(?:claude[\s_-]?code|codex|opencode|cursor|antigravity|gemini(?:[\s_-]?cli)?)\s*(?:to\s+|for\s+|:\s*)?/i;
export const TITLE_TASK_MAX = 48;

/** The agent's display name for a stored prefix ("claude-code" -> "Claude Code"); null when it names none. */
export function agentName(raw: string): string | null {
  return AGENTS[raw.trim().toLowerCase().replace(/\s+/g, "-")] ?? AGENTS[raw.trim().toLowerCase().replace(/[\s-]+/g, "_")] ?? null;
}

/** A short imperative task title from model-written text: no "The user wants ...", "Use Claude Code to ...", markup or
 *  second sentence; at most TITLE_TASK_MAX characters, cut at a word. "" when nothing is left. */
export function cleanTask(text: string | null | undefined): string {
  let t = String(text ?? "").replace(/[\p{Cc}\p{Cf}]+/gu, " ").replace(/[`*]+/g, "").replace(/^[#>\s]+/, "").replace(/\s+/g, " ").trim();
  for (let i = 0; i < 4; i++) {
    const before = t;
    t = t.replace(AGENT_PREFIX, "").replace(USER_LEAD, "").trim().replace(USE_AGENT, "").trim().replace(/^to\s+/i, "");
    if (t === before) break;
  }
  const cut = /^(.{8,}?[.!?:;])(\s|$)/.exec(t);
  if (cut) t = cut[1]!;
  t = t.replace(/[\s.!?:;,]+$/, "");
  if (t.length > TITLE_TASK_MAX) {
    const at = t.lastIndexOf(" ", TITLE_TASK_MAX);
    t = `${t.slice(0, at > 20 ? at : TITLE_TASK_MAX - 1).replace(/[\s,;:.-]+$/, "")}…`;
  }
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : "";
}

/** True when a title starts with an agent prefix or a "The user wants ..." / "Use Claude Code to ..." lead: cleanHelperTitle rewrites those. */
export const needsCleaning = (t: string): boolean => AGENT_PREFIX.test(t) || USER_LEAD.test(t) || USE_AGENT.test(t);

/** A helper's name as the tray shows it: "Claude Code · Write is_even(n) with tests" for a coding agent, else the clean task. */
export function cleanHelperTitle(goal: string | null | undefined): string {
  const g = String(goal ?? "").trim();
  const m = AGENT_PREFIX.exec(g);
  const agent = m ? agentName(m[1]!) : null;
  const task = cleanTask(m ? g.slice(m[0].length) : g);
  if (agent) return task ? `${agent} · ${task}` : agent;
  return task;
}

/* ---------------- a summary without pasted diff text ---------------- */

export interface Changes { files: Array<{ path: string; status?: "A" | "M" | "D" | "R" }>; added: number; removed: number }
const STAT_LINE = /(?:^|\s)([\w./@+-]+(?:\/[\w./@+-]+)*\.\w+|[\w./@-]+\/[\w./@-]+)\s+\|\s+(\d+)\s*([+-]*)/g;
const SHORTSTAT = /\b(\d+)\s+files?\s+changed(?:,\s*(\d+)\s+insertions?\(\+\))?(?:,\s*(\d+)\s+deletions?\(-\))?/i;
const NAME_STATUS_RUN = /(?:(?:^|\s)[AMDR]\s+[\w./@+-]+\.\w+)+\s*$/;

/**
 * A summary the way the person reads it: the helper's prose without the `git diff --stat` / `git status -s` block that
 * coding agents paste at its end ("A is_even.py  is_even.py | 3 +++  2 files changed, 20 insertions(+)"), plus the files
 * and counts that block listed. `text` is unchanged (and `changes` null) when it holds no such block.
 */
export function splitChanges(raw: string | null | undefined): { text: string; changes: Changes | null } {
  const src = String(raw ?? "");
  STAT_LINE.lastIndex = 0;
  const first = STAT_LINE.exec(src);
  const short = SHORTSTAT.exec(src);
  if (!first && !short) return { text: src.trim(), changes: null };
  let cut = first ? first.index : short!.index;
  if (short && short.index < cut) cut = short.index;
  const head = src.slice(0, cut);
  const lead = NAME_STATUS_RUN.exec(head);
  const status = new Map<string, "A" | "M" | "D" | "R">();
  if (lead) {
    for (const m of lead[0].matchAll(/([AMDR])\s+([\w./@+-]+\.\w+)/g)) status.set(m[2]!, m[1] as "A" | "M" | "D" | "R");
  }
  const text = (lead ? head.slice(0, lead.index) : head).replace(/[\s\-–—:]+$/, "").trim();
  const files: Changes["files"] = [];
  STAT_LINE.lastIndex = cut > 0 ? Math.max(0, cut - 1) : 0;
  const body = src.slice(cut);
  for (const m of body.matchAll(new RegExp(STAT_LINE.source, "g"))) {
    if (!files.some((f) => f.path === m[1])) files.push({ path: m[1]!, ...(status.has(m[1]!) ? { status: status.get(m[1]!) } : {}) });
  }
  for (const [path, s] of status) if (!files.some((f) => f.path === path)) files.push({ path, status: s });
  let added = Number(short?.[2] ?? 0), removed = Number(short?.[3] ?? 0);
  if (!short) for (const m of body.matchAll(new RegExp(STAT_LINE.source, "g"))) { added += (m[3] ?? "").split("+").length - 1; removed += (m[3] ?? "").split("-").length - 1; }
  return { text, changes: files.length || added || removed ? { files, added, removed } : null };
}

/* ---------------- the live step in plain words ---------------- */

export interface PhraseWords {
  editing: (file: string) => string;
  reading: (file: string) => string;
  tests: string;
  building: string;
}
const TESTS = /\b(test|tests|pytest|unittest|vitest|jest|mocha|rspec|go test|cargo test|playwright)\b/i;
const BUILD = /\b(build|compile|tsc|webpack|vite build|make|cargo build)\b/i;

/**
 * The step a helper is on, in plain words ("Editing is_even.py", "Running tests", "Reading price.ts"). `label` and `target`
 * are the step's own words in the person's language (toolLabelText / toolTargetText); null when no short phrase fits (the
 * caller then shows the label itself).
 */
export function stepPhrase(label: string, target: string | undefined, w: PhraseWords): string | null {
  const l = label.toLowerCase();
  const file = target && !/\s/.test(target) ? target : undefined;
  if (/^(edit|writ|creat|updat|chang|modif|add)/.test(l) && file) return w.editing(file);
  if (/^(read|open|view|look)/.test(l) && file) return w.reading(file);
  if (/command|shell|bash|terminal|ran\b|runn/.test(l) && target) {
    if (TESTS.test(target)) return w.tests;
    if (BUILD.test(target)) return w.building;
  }
  return null;
}

/** A finished helper's one short line: the first sentence of its prose, at most `max` characters. */
export function shortLine(text: string, max = 80): string {
  const t = text.replace(/\s+/g, " ").replace(/[*_`#>]+/g, "").trim();
  const cut = /^(.{12,}?[.!?])(\s|$)/.exec(t);
  const one = (cut ? cut[1]! : t).replace(/[\s.:;,]+$/, "");
  if (one.length <= max) return one;
  const at = one.lastIndexOf(" ", max);
  return `${one.slice(0, at > 24 ? at : max).replace(/[\s,;:.-]+$/, "")}…`;
}
