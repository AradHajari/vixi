// Live card fixtures for screenshots, previews and tests: the acceptance scenarios (merge conflict, compare, form,
// draft email, progress). Each is a valid vixi-ui/1 spec (live/logic.test.ts checks), plus `fixtureTurns()` that wraps
// them as ui_show tool calls in a thread so the real Chat renderers can draw them.
import type { UiCard } from "@hermes/protocol";

export const MERGE: UiCard = {
  schema: "vixi-ui/1",
  title: "Merge feature/auth into main",
  subtitle: "~/demo · 2 files conflict",
  glyph: "github",
  state: "Conflict",
  tone: "warning",
  summary: "Merging feature/auth into main: 2 files conflict (auth.ts, config.json). Resolve them, then merge.",
  body: [
    {
      type: "commit_graph", id: "graph",
      branches: [{ name: "feature/auth" }, { name: "main" }],
      commits: [
        { id: "a1b2c3d", branch: 1, message: "Initial commit" },
        { id: "b2c3d4e", branch: 0, message: "Add session tokens", parents: ["a1b2c3d"] },
        { id: "c3d4e5f", branch: 1, message: "Rename config keys", parents: ["a1b2c3d"] },
        { id: "d4e5f6a", branch: 0, message: "Refresh tokens on expiry", parents: ["b2c3d4e"] },
        { id: "e5f6a7b", branch: 1, message: "Bump timeout to 30s", parents: ["c3d4e5f"] },
        { id: "merge", branch: 0, message: "Merge main into feature/auth", parents: ["d4e5f6a", "e5f6a7b"], pending: true },
      ],
    },
    { type: "text", md: "Both branches changed the token timeout and the config key names." },
    {
      type: "diff", id: "auth.ts", file: "src/auth.ts", language: "ts", ours_label: "feature/auth", theirs_label: "main",
      hunks: [
        { id: "h1", before: ["export function session(user: User) {"], ours: ["  const ttl = TOKEN_TTL * 2;"], theirs: ["  const ttl = config.timeoutMs;"], after: ["  return sign(user, ttl);"] },
        { id: "h2", before: ["// refresh"], ours: ["  if (expired(t)) return refresh(t);"], theirs: ["  if (t.exp < now()) throw new Expired();"], after: ["}"] },
      ],
    },
    {
      type: "diff", id: "config.json", file: "config.json", language: "json", ours_label: "feature/auth", theirs_label: "main",
      hunks: [{ id: "h3", ours: ['  "tokenTtl": 3600,'], theirs: ['  "timeoutMs": 30000,'] }],
    },
  ],
  actions: [
    { id: "resolve", label: "Resolve conflicts", style: "primary" },
    { id: "abort", label: "Abort merge", style: "secondary" },
  ],
};

/** The same card two states later: resolved, waiting for the hold-to-merge. */
export const MERGE_RESOLVED: UiCard = {
  ...MERGE,
  state: "Resolved",
  tone: "success",
  summary: "Conflicts resolved in auth.ts and config.json. Hold Merge to finish.",
  body: MERGE.body.map((n) => (n.type === "diff" ? { ...n, resolved: true, hunks: n.hunks.map((h) => ({ ...h, choice: "both" as const })) } : n)),
  actions: [{ id: "merge", label: "Merge pull request", style: "primary", hold: true, consent: "Merge feature/auth into main in ~/demo" }],
};

export const COMPARE: UiCard = {
  schema: "vixi-ui/1",
  title: "Laptops for video editing",
  subtitle: "Under $1,500",
  glyph: "laptop",
  summary: "3 laptops under $1,500 for video editing: MacBook Air M4 (recommended), ASUS ProArt P16, Dell XPS 14.",
  body: [
    {
      type: "compare", id: "pick", action: "choose",
      options: [
        { id: "mba", title: "MacBook Air 15\" M4", subtitle: "24 GB · 512 GB", price: "$1,399", recommended: true, points: ["Fanless, quiet", "18 h battery", "Final Cut runs well"] },
        { id: "proart", title: "ASUS ProArt P16", subtitle: "RTX 4060 · 32 GB", price: "$1,499", points: ["OLED 4K screen", "Best for Premiere / DaVinci", "Heavier: 1.9 kg"] },
        { id: "xps", title: "Dell XPS 14", subtitle: "Core Ultra 7 · 16 GB", price: "$1,299", points: ["Compact", "Good colour", "Thermals limit long exports"] },
      ],
    },
  ],
  actions: [{ id: "choose", label: "Choose", style: "primary" }],
};

export const FORM: UiCard = {
  schema: "vixi-ui/1",
  title: "Weekly rent reminder",
  glyph: "calendar",
  summary: "Set up a weekly reminder to pay rent: pick the day, time and an optional note.",
  body: [
    {
      type: "form", id: "reminder",
      fields: [
        { id: "day", label: "Day", kind: "select", required: true, value: "fri", options: [
          { id: "mon", label: "Monday" }, { id: "tue", label: "Tuesday" }, { id: "wed", label: "Wednesday" }, { id: "thu", label: "Thursday" },
          { id: "fri", label: "Friday" }, { id: "sat", label: "Saturday" }, { id: "sun", label: "Sunday" },
        ] },
        { id: "time", label: "Time", kind: "time", required: true, value: "09:00" },
        { id: "amount", label: "Amount", kind: "number", min: 0, placeholder: "1800" },
        { id: "note", label: "Note", kind: "longtext", maxLength: 200, help: "Shown in the reminder." },
        { id: "push", label: "Also notify my phone", kind: "toggle", value: true },
      ],
    },
  ],
  actions: [
    { id: "create", label: "Create reminder", style: "primary" },
    { id: "cancel", label: "Not now", style: "secondary" },
  ],
};

export const DRAFT_EMAIL: UiCard = {
  schema: "vixi-ui/1",
  title: "Email to Dana",
  glyph: "mail",
  state: "Draft",
  summary: "Draft to Dana: \"Running about 15 minutes late, sorry! See you soon.\" Hold Send to send it.",
  body: [
    { type: "keyvalue", items: [{ k: "To", v: "dana@example.com" }, { k: "Subject", v: "Running late" }] },
    { type: "form", id: "draft", fields: [{ id: "body", label: "Message", kind: "longtext", required: true, value: "Hi Dana,\n\nRunning about 15 minutes late, sorry! See you soon." }] },
  ],
  actions: [
    { id: "send", label: "Send", style: "destructive", hold: true, consent: "Send this email to dana@example.com" },
    { id: "discard", label: "Discard", style: "secondary" },
  ],
};

export const PROGRESS: UiCard = {
  schema: "vixi-ui/1",
  title: "Organizing Downloads",
  glyph: "download",
  state: "Working",
  tone: "working",
  summary: "Sorting 142 files in Downloads by type: 3 of 5 steps done.",
  body: [
    {
      type: "progress", id: "steps",
      steps: [
        { id: "scan", label: "Scan Downloads", status: "done", detail: "142 files" },
        { id: "folders", label: "Create folders", status: "done" },
        { id: "images", label: "Move images", status: "done", detail: "58 files" },
        { id: "docs", label: "Move documents", status: "running" },
        { id: "rest", label: "Move everything else", status: "pending" },
      ],
    },
  ],
  actions: [{ id: "stop", label: "Stop", style: "secondary" }],
};

export const FIXTURES = { merge: MERGE, mergeResolved: MERGE_RESOLVED, compare: COMPARE, form: FORM, draftEmail: DRAFT_EMAIL, progress: PROGRESS } as const;
export type FixtureName = keyof typeof FIXTURES;

/** A thread with each fixture as an assistant turn whose ui_show call returned it (version 1), for screenshots. */
export function fixtureTurns(names: FixtureName[] = ["merge", "compare", "form", "draftEmail", "progress"]) {
  return names.map((name, i) => {
    const spec = FIXTURES[name];
    return {
      id: `fx-${name}`, role: "assistant" as const, text: spec.summary, status: "done" as const,
      steps: [{
        id: `fx-call-${name}`, name: "ui_show", args: { spec }, preview: null, status: "done" as const, startedAt: i, endedAt: i, textOffset: 0,
        result: { json: { ok: true, card_id: `c_${name}`, version: 1, spec } },
      }],
    };
  });
}
