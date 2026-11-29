// "What Vixi knows" in the mock API: the memory tree and the skills tree an instance serves under /hermes-cloud
// (python/hermes_cloud/hermes_cloud/knowledge.py; client calls in packages/client/src/index.ts, "What Vixi knows").
// The store is plain data with one `call()` so the UI check scripts can answer the same routes from Playwright.
// Only erasable TypeScript and type-only imports here: the scripts load this file straight from Node.
import type http from "node:http";

export interface MockFact {
  date: string; text: string; source: string;
  tier: "short" | "long"; sensitivity: "normal" | "personal" | "sensitive";
  mention_count: number; sessions: number; created_at: string; last_edited_at: string; last_reinforced_at: string; last_used_at: string; user_edited: boolean;
  /** Memory v2: the day a temporary fact is for (YYYY-MM-DD). */
  until?: string;
}
/** Memory v2: a fact that left the live memory by itself (client ArchivedFact). */
export interface MockArchived { id: string; path: string; text: string; date: string; why: "expired" | "replaced" | "merged" | "project" | "review" | ""; archived_at: string; replaced_by?: string }

/** Sample archive: one of each reason. */
export function sampleArchive(): MockArchived[] {
  return [
    { id: "a1", path: "work/projects", text: "Launch review moved to Thursday", date: day(30), why: "expired", archived_at: day(9) },
    { id: "a2", path: "home", text: "Lives on Elm Street", date: day(400), why: "replaced", replaced_by: "Lives on Harbour Road", archived_at: day(60) },
    { id: "a3", path: "work/projects/atlas", text: "Atlas uses the old billing API", date: day(90), why: "project", archived_at: day(20) },
  ];
}
export interface MockMemNode { path: string; name: string; summary: string; facts: MockFact[]; count: number; children: MockMemNode[] }
export interface MockSkillNode {
  path: string; kind: "branch" | "leaf"; name: string; description: string; tools: string[]; learned: boolean; edited: boolean; locked: boolean;
  children: MockSkillNode[]; usage_count?: number; last_used?: string; preopened?: number; strength?: number; linked?: Array<{ path: string; weight: number }>;
}
interface Leaf { path: string; name: string; description: string; tools: string[]; body: string; learned: boolean; edited: boolean; locked: boolean; original?: string; uses: number; lastDays: number | null; tool?: unknown }
interface Note { summary: string; facts: MockFact[] }
export interface KnowledgeReply { status: number; body?: unknown; raw?: string; contentType?: string; disposition?: string }

const DAY = 86_400_000;
const day = (ago: number, now = Date.now()) => new Date(now - ago * DAY).toISOString().slice(0, 10);
const last = (p: string) => p.split("/").pop()!;
const within = (p: string, of: string) => p === of || p.startsWith(of + "/");

function fact(text: string, ago: number, source: string, o: Partial<MockFact> = {}): MockFact {
  const d = day(ago);
  return {
    date: d, text, source, tier: "long", sensitivity: "normal", mention_count: 1, sessions: 1, created_at: d, last_edited_at: "",
    last_reinforced_at: d, last_used_at: day(Math.max(0, ago - 3)), user_edited: source === "user", ...o,
  };
}

/** Sample memory: every tier, sensitivity and source the page shows, nested two levels deep. */
export function sampleMemory(): Map<string, Note> {
  return new Map<string, Note>([
    ["about", { summary: "Product designer in Vancouver. Likes short answers and plain words.", facts: [
      fact("Lives in Vancouver, Canada", 62, "sess_intro", { mention_count: 6, sessions: 4 }),
      fact("Works as a product designer at a small studio", 62, "sess_intro", { mention_count: 3, sessions: 3 }),
      fact("Birthday is 14 March", 40, "user", { sensitivity: "personal" }),
      fact("Prefers metric units and the 24-hour clock", 21, "sess_trip", { mention_count: 2, sessions: 2 }),
    ] }],
    ["people", { summary: "", facts: [] }],
    ["people/dana", { summary: "Partner. Vegetarian, works at the hospital.", facts: [
      fact("Dana is my partner", 58, "sess_intro", { sensitivity: "personal", mention_count: 5, sessions: 4 }),
      fact("Dana is vegetarian", 33, "sess_dinner", { mention_count: 3, sessions: 2 }),
      fact("Dana works night shifts on Thursdays this month", 4, "sess_week", { tier: "short" }),
    ] }],
    ["people/sam", { summary: "Manager at the studio.", facts: [
      fact("Sam is my manager; weekly one-to-one on Mondays at 10:00", 45, "sess_work", { mention_count: 2, sessions: 2 }),
      fact("Sam prefers updates as three bullet points", 12, "user"),
    ] }],
    ["preferences", { summary: "How answers and plans should look.", facts: [
      fact("Keep answers short, then offer more detail", 50, "user", { mention_count: 4, sessions: 4 }),
      fact("No exclamation marks in emails written for me", 28, "sess_mail"),
    ] }],
    ["preferences/food", { summary: "", facts: [
      fact("Loves Thai food, medium spicy", 30, "sess_dinner", { mention_count: 2, sessions: 2 }),
      fact("Does not drink coffee after 14:00", 9, "import"),
    ] }],
    ["preferences/travel", { summary: "", facts: [
      fact("Aisle seat, carry-on only", 21, "sess_trip", { mention_count: 3, sessions: 2 }),
      fact("Planning a weekend in Lisbon next month", 2, "sess_trip", { tier: "short", until: day(-30) }),
    ] }],
    ["work", { summary: "Studio work, mostly the Atlas redesign.", facts: [
      fact("Preparing the Q4 board deck this week", 1, "sess_week", { tier: "short", mention_count: 2 }),
      fact("Uses Figma, Linear and Google Docs at work", 37, "sess_work", { mention_count: 4, sessions: 3 }),
    ] }],
    ["work/projects/atlas", { summary: "Redesign of the Atlas dashboard, due in December.", facts: [
      fact("Atlas launch date is 9 December", 14, "sess_work", { mention_count: 2, sessions: 2 }),
      fact("The client contact for Atlas is Priya", 14, "sess_work"),
    ] }],
    ["health", { summary: "", facts: [
      fact("Allergic to penicillin", 55, "user", { sensitivity: "sensitive" }),
      fact("Physio appointment every second Wednesday", 6, "sess_week", { sensitivity: "sensitive", tier: "short" }),
    ] }],
    ["home", { summary: "", facts: [
      fact("Recycling goes out on Tuesday morning", 19, "import"),
      fact("Has a cat called Miso", 60, "sess_intro", { sensitivity: "personal", mention_count: 3, sessions: 3 }),
    ] }],
  ]);
}

const body = (title: string, steps: string[]) => `# ${title}\n\n## When to use\nWhen the user asks for this, or it clearly helps with what they are doing.\n\n## Steps\n${steps.map((s, i) => `${i + 1}. ${s}`).join("\n")}\n\n## Notes\n- Ask before sending or paying.\n- Keep the result short.\n`;

const TOOL_CODE = `def run(args):
    total = 0.0
    for line in args["csv"].splitlines()[1:]:
        date, category, amount = line.split(";")
        if category == args["category"]:
            total += float(amount.replace(".", "").replace(",", "."))
    return round(total, 2)
`;
/** A learned skill with saved code (an agent-made tool): what GET /skills/leaf returns in its \`tool\` field. */
const toolLeaf = (verdict: "approved" | "pending") => ({
  body: "Use for exports from German and Dutch banks.\n\n## Tool (saved code)\nCall: `skill_tool(action=\"run\", path=\"...\", args={csv: string, category: string})`.\nVersion 1.0.0. Internet: none. No other programs, no secrets.\n"
    + (verdict === "approved" ? "Reviewed 2026-11-19: approved by static scan + model review (gemini-3.8-flash)." : "Waiting for its security review (the reviewer was unreachable). It will not run until the review approves it; the next run retries the review."),
  tool: {
    version: "1.0.0", permissions: ["Internet: none"], code: TOOL_CODE, runnable: verdict === "approved",
    review: verdict === "approved"
      ? { verdict, reasons: ["Pure arithmetic on the given text; no files, network or programs.", "Behaviour matches the description."], at: Date.parse("2026-11-19T15:20:00Z") / 1000, model: "gemini-3.8-flash", risk: "low", warnings: [] }
      : { verdict, reasons: ["the security reviewer is unreachable right now; the package was not approved (it asks for: Internet: none)"], at: Date.parse("2026-11-19T15:24:00Z") / 1000, model: null, risk: null, warnings: [] },
  },
});

/** Sample skills: 13 leaves in 6 branches, with usage, learned / edited / locked ones. */
export function sampleSkills(): { branches: Map<string, { name: string; description: string }>; leaves: Map<string, Leaf> } {
  const branches = new Map([
    ["productivity", { name: "Productivity", description: "Email, calendar and notes." }],
    ["productivity/email", { name: "Email", description: "Reading, sorting and writing email." }],
    ["research", { name: "Research", description: "Finding and comparing things on the web." }],
    ["travel", { name: "Travel", description: "Trips, bookings and expenses." }],
    ["coding", { name: "Coding", description: "Working in code and on GitHub." }],
    ["home", { name: "Home", description: "Everyday life at home." }],
    ["finance", { name: "Finance", description: "Money, bank exports and checks." }],
  ]);
  const L = (path: string, name: string, description: string, tools: string[], uses: number, lastDays: number | null, o: Partial<Leaf> = {}): [string, Leaf] =>
    [path, { path, name, description, tools, body: body(name, ["Check what is already known.", "Do the work with the tools listed.", "Show the result and what changed."]), learned: false, edited: false, locked: false, uses, lastDays, ...o }];
  const leaves = new Map<string, Leaf>([
    L("productivity/email/triage", "Inbox triage", "Sort new email into reply, read later and ignore.", ["gmail_search", "gmail_label"], 48, 0),
    L("productivity/email/weekly-digest", "Weekly digest", "Friday summary of the week's email, the way you like it: three bullets per thread.", ["gmail_search"], 9, 5, { learned: true }),
    L("productivity/scheduling", "Scheduling", "Find a time that works and put it on the calendar.", ["calendar_find", "calendar_create"], 31, 1),
    L("productivity/meeting-notes", "Meeting notes", "Turn a transcript into decisions, owners and dates.", ["document_create"], 12, 8, { learned: true, edited: true }),
    L("research/web-research", "Web research", "Read several sources and answer with links.", ["web_search", "web_read"], 64, 0),
    L("research/price-compare", "Price compare", "Compare the same product across shops, with delivery.", ["web_search", "browser"], 7, 11, { learned: true, locked: true }),
    L("travel/flights", "Flights", "Search flights and hold the best option for approval.", ["browser", "web_search"], 5, 21),
    L("travel/expense-report", "Expense report", "Collect receipts from email into one spreadsheet.", ["gmail_search", "spreadsheet_create"], 3, 34, { learned: true }),
    L("coding/code-review", "Code review", "Read a diff and point out bugs before style.", ["github_git", "terminal"], 22, 2),
    L("coding/github-pr", "Pull requests", "Open a pull request with a clear summary and test notes.", ["github_git"], 0, null, { locked: true }),
    L("home/meal-plan", "Meal plan", "A week of dinners from what is in the fridge, vegetarian on Dana's nights.", ["todo_create"], 4, 3, { learned: true }),
    L("finance/eu-csv-total", "Eu csv total", "Total a category in a European-format bank CSV (; and decimal commas)", ["skill_tool"], 6, 1, { learned: true, ...toolLeaf("approved") }),
    L("finance/iban-check", "Iban check", "Validate IBANs with the ISO 13616 mod-97 checksum", ["skill_tool"], 0, null, { learned: true, ...toolLeaf("pending") }),
  ]);
  return { branches, leaves };
}

function exportMd(mem: Map<string, Note>): string {
  let out = "# What Vixi knows\n";
  for (const [p, n] of mem) {
    if (!n.summary && !n.facts.length) continue;
    out += `\n## ${p}\n${n.summary ? `\n${n.summary}\n` : ""}${n.facts.length ? `\n${n.facts.map((f) => `- ${f.date} ${f.text}`).join("\n")}\n` : ""}`;
  }
  return out;
}

/** One person's knowledge. `call()` answers a route below `/hermes-cloud` (e.g. "GET", "/memory/search"). */
export function createKnowledgeStore() {
  let mem = sampleMemory();
  let { branches, leaves } = sampleSkills();
  let archive = sampleArchive();
  let undo: { id: string; at: string; scope: "memory" | "memory+skills"; expires: string; mem: Map<string, Note>; leaves: Map<string, Leaf> } | null = null;

  const paths = () => {
    const all = new Set<string>();
    for (const p of mem.keys()) { const seg = p.split("/"); seg.forEach((_, i) => all.add(seg.slice(0, i + 1).join("/"))); }
    return [...all];
  };
  const kids = (parent: string, all: string[]) => all.filter((p) => (parent ? p.startsWith(parent + "/") : true) && p.split("/").length === (parent ? parent.split("/").length + 1 : 1));
  const node = (path: string, all = paths()): MockMemNode => {
    const n = mem.get(path) ?? { summary: "", facts: [] };
    const children = kids(path, all).map((k) => node(k, all));
    return { path, name: last(path), summary: n.summary, facts: n.facts, count: n.facts.length + children.reduce((s, c) => s + c.count, 0), children };
  };
  const overview = () => {
    const all = paths();
    const tree = kids("", all).map((p) => node(p, all));
    return { tree, outline: all.join("\n"), facts: tree.reduce((s, n) => s + n.count, 0), undo: undo ? { id: undo.id, at: undo.at, scope: undo.scope, expires: undo.expires } : null, archived: archive.length };
  };
  const note = (path: string) => { let n = mem.get(path); if (!n) mem.set(path, (n = { summary: "", facts: [] })); return n; };
  const move = (from: string, to: string) => {
    const next = new Map<string, Note>();
    for (const [p, n] of mem) next.set(within(p, from) ? to + p.slice(from.length) : p, n);
    mem = next;
  };

  const skillNode = (path: string): MockSkillNode => {
    const l = leaves.get(path);
    if (l) {
      return {
        path, kind: "leaf", name: l.name, description: l.description, tools: l.tools, learned: l.learned, edited: l.edited, locked: l.locked, children: [],
        usage_count: l.uses, last_used: l.lastDays === null ? "" : day(l.lastDays), preopened: 0, strength: Math.min(1, l.uses / 50), linked: [],
      };
    }
    const b = branches.get(path) ?? { name: last(path), description: "" };
    const depth = path.split("/").length + 1;
    const below = new Set<string>();
    for (const p of [...branches.keys(), ...leaves.keys()]) if (p.startsWith(path + "/")) below.add(p.split("/").slice(0, depth).join("/"));
    const children = [...below].map(skillNode);
    return { path, kind: "branch", name: b.name, description: b.description, tools: [], learned: children.some((c) => c.learned), edited: false, locked: false, children };
  };
  const skillsTree = () => {
    const tops = new Set<string>();
    for (const p of [...branches.keys(), ...leaves.keys()]) tops.add(p.split("/")[0]!);
    return { tree: [...tops].map(skillNode), learned: [...leaves.values()].filter((l) => l.learned).length };
  };
  const leafOut = (l: Leaf) => ({ path: l.path, name: l.name, description: l.description, tools: l.tools, triggers: [], related: [], body: l.body, learned: l.learned, edited: l.edited, locked: l.locked, ...(l.original ? { original: l.original } : {}), ...(l.tool ? { tool: l.tool } : {}) });

  // Memory review (sidecar vixi-memory/sweep.py): due at first, ~1.2 s of "preparing", then four proposals over the
  // sample facts (one per kind). MOCK_REVIEW=none = nothing to propose; MOCK_REVIEW=fail = the start fails.
  type Proposal = { id: string; kind: "merge" | "resolve" | "update" | "remove"; facts: Array<{ path: string; text: string; date: string; id: string }>; text: string; reason: string; source: "rules" | "model"; status: "pending" | "applied" | "dismissed" | "failed"; error?: string };
  let review: { id: string; created: string; facts: number; proposals: Proposal[]; model: boolean } | null = null;
  let reviewReadyAt = 0;
  let lastRun = "";
  let snoozed = "";
  const ref = (path: string, text: string) => ({ path, text, date: mem.get(path)?.facts.find((f) => f.text === text)?.date ?? day(0), id: "" });
  const buildReview = () => {
    if (!mem.get("about")?.facts.some((f) => f.text === "Lives in Toronto")) note("about").facts.push(fact("Lives in Toronto", 420, "sess_old"));
    // a true duplicate (the same preference said twice in other words): what a merge is for. Two merely related facts
    // ("Sam is my manager" + "Sam prefers bullets") are never merged: the review policy forbids it
    if (!mem.get("preferences")?.facts.some((f) => f.text === "Likes short answers, with more detail only when asked")) note("preferences").facts.push(fact("Likes short answers, with more detail only when asked", 7, "sess_mail"));
    const props: Proposal[] = process.env.MOCK_REVIEW === "none" ? [] : [
      { id: "r1", kind: "resolve", facts: [ref("about", "Lives in Vancouver, Canada"), ref("about", "Lives in Toronto")], text: "Lives in Vancouver, Canada", reason: "conflict", source: "rules", status: "pending" },
      { id: "r2", kind: "merge", facts: [ref("preferences", "Keep answers short, then offer more detail"), ref("preferences", "Likes short answers, with more detail only when asked")], text: "Keep answers short, then offer more detail", reason: "The same preference, said twice.", source: "rules", status: "pending" },
      { id: "r3", kind: "update", facts: [ref("preferences/travel", "Planning a weekend in Lisbon next month")], text: "Planning a weekend in Lisbon in December", reason: "“Next month” goes out of date; this names the month.", source: "model", status: "pending" },
      { id: "r4", kind: "remove", facts: [ref("work", "Preparing the Q4 board deck this week")], text: "", reason: "A task for one week that has passed.", source: "model", status: "pending" },
    ];
    return { id: "rev1", created: day(0), facts: overview().facts, proposals: props, model: true };
  };
  const reviewStatus = () => {
    if (reviewReadyAt && Date.now() >= reviewReadyAt) { review = buildReview(); reviewReadyAt = 0; lastRun = day(0); }
    const pending = review?.proposals.filter((p) => p.status === "pending").length ?? 0;
    const next = snoozed || (lastRun ? day(-90) : day(-1));
    return { due: !lastRun && !snoozed && !reviewReadyAt, last_run: lastRun, next_due: next, facts: overview().facts, running: !!reviewReadyAt, review, pending };
  };
  const retire = (path: string, text: string, why: MockArchived["why"], by?: string) => {
    const n = mem.get(path); const i = n ? n.facts.findIndex((f) => f.text === text) : -1;
    if (!n || i < 0) return false;
    const [f] = n.facts.splice(i, 1);
    archive = [{ id: `rv${Date.now().toString(36)}${archive.length}`, path, text, date: f!.date, why, archived_at: day(0), ...(by ? { replaced_by: by } : {}) }, ...archive];
    return true;
  };
  const applyReview = (approve: string[], dismiss: string[]) => {
    let applied = 0;
    for (const p of review?.proposals ?? []) {
      if (p.status !== "pending") continue;
      if (dismiss.includes(p.id)) { p.status = "dismissed"; continue; }
      if (!approve.includes(p.id)) continue;
      const live = p.facts.every((r) => mem.get(r.path)?.facts.some((f) => f.text === r.text));
      if (!live) { p.status = "failed"; p.error = "changed"; continue; }
      const keep = p.facts[0]!;
      if (p.kind === "update" || (p.kind === "merge" && p.text && p.text !== keep.text)) {
        const n = mem.get(keep.path)!; const i = n.facts.findIndex((f) => f.text === keep.text);
        archive = [{ id: `rv${Date.now().toString(36)}u`, path: keep.path, text: keep.text, date: keep.date, why: p.kind === "merge" ? "merged" : "review", archived_at: day(0), replaced_by: p.text }, ...archive];
        n.facts[i] = { ...n.facts[i]!, text: p.text, last_edited_at: day(0), user_edited: true };
        applied++;
      }
      if (p.kind === "remove") { retire(keep.path, keep.text, "review"); applied++; }
      if (p.kind === "merge" || p.kind === "resolve") for (const r of p.facts.slice(1)) { retire(r.path, r.text, p.kind === "merge" ? "merged" : "replaced", p.text || keep.text); applied++; }
      p.status = "applied";
    }
    return applied;
  };

  const bad = (status: number, message: string): KnowledgeReply => ({ status, body: { error: { code: status === 404 ? "not_found" : "invalid", message } } });

  function call(method: string, route: string, q: URLSearchParams, b: Record<string, unknown>): KnowledgeReply | null {
    const s = (k: string) => String(b[k] ?? "").trim();
    const at = `${method} ${route}`;
    switch (at) {
      case "GET /memory": return { status: 200, body: overview() };
      case "GET /memory/node": return mem.has(q.get("path") ?? "") || paths().includes(q.get("path") ?? "") ? { status: 200, body: { node: node(q.get("path")!) } } : bad(404, "No such place.");
      case "GET /memory/search": {
        const needle = (q.get("q") ?? "").trim().toLowerCase();
        const results: Array<{ path: string; text: string }> = [];
        if (needle) for (const [p, n] of mem) {
          if (n.summary.toLowerCase().includes(needle)) results.push({ path: p, text: n.summary });
          for (const f of n.facts) if (f.text.toLowerCase().includes(needle) || p.includes(needle)) results.push({ path: p, text: f.text });
        }
        if (needle) for (const a of archive) if (a.text.toLowerCase().includes(needle)) results.push({ path: a.path, text: a.text, archived: a.why || "expired" } as { path: string; text: string });
        return { status: 200, body: { results: results.slice(0, 40) } };
      }
      case "POST /memory/fact": {
        if (!s("path") || !s("text")) return bad(400, "A place and some text are needed.");
        note(s("path")).facts.push(fact(s("text"), 0, "user"));
        return { status: 200, body: { node: node(s("path")) } };
      }
      case "PATCH /memory/fact": case "DELETE /memory/fact": {
        const n = mem.get(s("path")); const i = n ? n.facts.findIndex((f) => f.text === s("text")) : -1;
        if (!n || i < 0) return bad(404, "That fact is no longer there.");
        if (method === "DELETE") n.facts.splice(i, 1);
        else n.facts[i] = { ...n.facts[i]!, text: s("new_text"), last_edited_at: day(0), user_edited: true };
        return { status: 200, body: { node: node(s("path")) } };
      }
      case "PATCH /memory/fact/meta": {
        const n = mem.get(s("path")); const i = n ? n.facts.findIndex((f) => f.text === s("text")) : -1;
        if (!n || i < 0) return bad(404, "That fact is no longer there.");
        const f = { ...n.facts[i]! };
        if (typeof b.sensitivity === "string") f.sensitivity = b.sensitivity as MockFact["sensitivity"];
        if (f.sensitivity === "sensitive" || b.keep === true) { f.tier = "long"; delete f.until; }
        else if (b.keep === false) f.tier = "short";
        if (typeof b.until === "string") f.until = b.until;
        n.facts[i] = f;
        return { status: 200, body: { node: node(s("path")) } };
      }
      case "GET /memory/archive": return { status: 200, body: { archived: archive } };
      case "POST /memory/archive/restore": case "DELETE /memory/archive": {
        const a = archive.find((x) => x.id === s("id") || x.text === s("id"));
        if (!a) return bad(404, "That fact is no longer in the archive.");
        archive = archive.filter((x) => x !== a);
        if (method === "DELETE") return { status: 200, body: { ok: true, archived: archive } };
        note(a.path).facts.push(fact(a.text, 0, "user"));
        return { status: 200, body: { node: node(a.path), archived: archive } };
      }
      case "POST /memory/fact/move": {
        const n = mem.get(s("path")); const i = n ? n.facts.findIndex((f) => f.text === s("text")) : -1;
        if (!n || i < 0 || !s("to_path")) return bad(404, "That fact is no longer there.");
        note(s("to_path")).facts.push(...n.facts.splice(i, 1));
        return { status: 200, body: { ok: true, to: s("to_path") } };
      }
      case "PATCH /memory/node": note(s("path")).summary = s("summary"); return { status: 200, body: { node: node(s("path")) } };
      case "DELETE /memory/node": {
        const path = q.get("path") ?? "";
        const gone = [...mem.keys()].filter((p) => within(p, path));
        if (!gone.length) return bad(404, "No such place.");
        gone.forEach((p) => mem.delete(p));
        return { status: 200, body: { ok: true, deleted: gone } };
      }
      case "POST /memory/move": {
        if (!s("to_path") || within(s("to_path"), s("path"))) return bad(400, "Pick a different place.");
        move(s("path"), s("to_path"));
        return { status: 200, body: { ok: true, to: s("to_path") } };
      }
      case "POST /memory/merge": {
        const from = mem.get(s("path"));
        if (!from || !s("into") || within(s("into"), s("path"))) return bad(400, "Pick a different place.");
        note(s("into")).facts.push(...from.facts);
        mem.delete(s("path"));
        return { status: 200, body: { node: node(s("into")) } };
      }
      case "GET /memory/export": {
        const stamp = day(0);
        if (q.get("format") === "json") {
          const data = { format: "vixi-memory", version: 1, exported: new Date().toISOString(), memory: [...mem].map(([path, n]) => ({ path, summary: n.summary, facts: n.facts })), skills: [...leaves.values()].filter((l) => l.learned).map((l) => ({ path: l.path, text: l.body })) };
          return { status: 200, raw: JSON.stringify(data, null, 2), contentType: "application/json", disposition: `attachment; filename="vixi-memory-${stamp}.json"` };
        }
        return { status: 200, raw: exportMd(mem), contentType: "text/markdown; charset=utf-8", disposition: `attachment; filename="vixi-memory-${stamp}.md"` };
      }
      case "POST /memory/import": {
        if (b.format !== "vixi-memory" || !Array.isArray(b.memory)) return bad(400, "That file isn’t a Vixi memory export.");
        let facts = 0;
        for (const m of b.memory as Array<{ path?: string; summary?: string; facts?: Array<{ text?: string }> }>) {
          if (!m?.path) continue;
          const n = note(m.path);
          if (m.summary && !n.summary) n.summary = m.summary;
          for (const f of m.facts ?? []) if (f?.text && !n.facts.some((x) => x.text === f.text)) { n.facts.push(fact(f.text, 0, "import")); facts++; }
        }
        return { status: 200, body: { ok: true, facts, skills: 0, skipped: [] } };
      }
      case "POST /memory/reset": {
        if (b.confirm !== "RESET") return bad(400, "Type RESET to confirm.");
        const scope = b.scope === "memory+skills" ? "memory+skills" : "memory";
        undo = { id: `undo_${Date.now().toString(36)}`, at: new Date().toISOString(), scope, expires: new Date(Date.now() + 7 * DAY).toISOString(), mem, leaves };
        mem = new Map();
        if (scope === "memory+skills") leaves = new Map([...leaves].filter(([, l]) => !l.learned || l.edited));
        return { status: 200, body: { ok: true, undo: { id: undo.id, at: undo.at, scope, expires: undo.expires } } };
      }
      case "POST /memory/reset/undo": {
        if (!undo || undo.id !== b.id) return bad(404, "Nothing to undo.");
        mem = undo.mem; leaves = undo.leaves; undo = null;
        return { status: 200, body: { ok: true } };
      }
      case "GET /memory/review": return { status: 200, body: reviewStatus() };
      case "POST /memory/review": {
        if (process.env.MOCK_REVIEW === "fail") return bad(400, "The review could not start.");
        if (!reviewReadyAt) reviewReadyAt = Date.now() + 1200;
        return { status: 200, body: reviewStatus() };
      }
      case "POST /memory/review/apply": {
        const ids = (k: string) => (Array.isArray(b[k]) ? (b[k] as unknown[]).map(String) : []);
        const applied = applyReview(ids("approve"), ids("dismiss"));
        return { status: 200, body: { ...reviewStatus(), applied } };
      }
      case "POST /memory/review/snooze": { snoozed = day(-Math.max(1, Number(b.days) || 30)); return { status: 200, body: reviewStatus() }; }
      case "POST /memory/review/swap": {
        const p = review?.proposals.find((x) => x.id === s("id") && x.kind === "resolve" && x.status === "pending");
        if (!p) return bad(404, "No open proposal with that id.");
        p.facts = [p.facts[1]!, p.facts[0]!]; p.text = p.facts[0]!.text;
        return { status: 200, body: reviewStatus() };
      }
      case "GET /skills/tree": return { status: 200, body: skillsTree() };
      case "GET /skills/leaf": { const l = leaves.get(q.get("path") ?? ""); return l ? { status: 200, body: { leaf: leafOut(l) } } : bad(404, "No such skill."); }
      case "DELETE /skills/leaf": return leaves.delete(q.get("path") ?? "") ? { status: 200, body: { ok: true } } : bad(404, "No such skill.");
      case "PATCH /skills/leaf": case "POST /skills/revert": case "POST /skills/lock": case "POST /skills/move": {
        const l = leaves.get(s("path"));
        if (!l) return bad(404, "No such skill.");
        if (route === "/skills/move") {
          if (!s("to_path") || leaves.has(s("to_path"))) return bad(400, "Pick a different place.");
          leaves.delete(l.path); l.path = s("to_path"); leaves.set(l.path, l);
          return { status: 200, body: { ok: true, to: l.path } };
        }
        if (route === "/skills/lock") l.locked = b.locked !== false;
        else if (route === "/skills/revert") { if (l.original) l.body = l.original; l.original = undefined; l.edited = false; l.learned = false; }
        else {
          if (typeof b.name === "string" && b.name.trim()) l.name = b.name.trim();
          if (typeof b.description === "string") l.description = b.description;
          if (typeof b.body === "string") l.body = b.body;
        }
        return { status: 200, body: { leaf: leafOut(l) } };
      }
      default: return null;
    }
  }

  return {
    call,
    /** Nothing remembered and nothing learned (the empty page). */
    clear() { mem = new Map(); leaves = new Map(); branches = new Map(); undo = null; archive = []; },
  };
}

interface Deps {
  json: (res: http.ServerResponse, status: number, body?: unknown) => void;
  err: (res: http.ServerResponse, status: number, code: string, message: string, details?: Record<string, unknown>) => void;
  body: (req: http.IncomingMessage) => Promise<Record<string, unknown>>;
}

/** The edge routes `/u/hermes-cloud/memory*` and `/u/hermes-cloud/skills*`, one store per person. */
export function createMemoryMock(d: Deps) {
  const stores = new Map<string, ReturnType<typeof createKnowledgeStore>>();
  const failing = new Set<string>();
  const of = (uid: string) => { let s = stores.get(uid); if (!s) stores.set(uid, (s = createKnowledgeStore())); return s; };
  return {
    async handle(req: http.IncomingMessage, res: http.ServerResponse, url: URL, uid: string): Promise<boolean> {
      const mm = /^(?:\/u)?\/hermes-cloud(\/(?:memory|skills)(?:\/.*)?)$/.exec(url.pathname);
      if (!mm) return false;
      if (failing.has(uid)) { d.err(res, 503, "instance_unavailable", "Vixi is not reachable right now."); return true; }
      const m = req.method ?? "GET";
      const b = m === "GET" || m === "HEAD" ? {} : await d.body(req).catch(() => ({}));
      const r = of(uid).call(m, mm[1]!.replace(/\/$/, ""), url.searchParams, b);
      if (!r) return false;
      if (r.raw !== undefined) {
        res.writeHead(r.status, { "content-type": r.contentType ?? "text/plain", ...(r.disposition ? { "content-disposition": r.disposition } : {}) });
        res.end(r.raw);
      } else d.json(res, r.status, r.body);
      return true;
    },
    /** Test hooks (POST /__mock/memory/empty | fail | reset). */
    hooks: {
      empty: (uid: string) => { failing.delete(uid); of(uid).clear(); },
      fail: (uid: string, on: boolean) => { if (on) failing.add(uid); else failing.delete(uid); },
      reset: (uid: string) => { stores.delete(uid); failing.delete(uid); },
    },
    reset() { stores.clear(); failing.clear(); },
  };
}
