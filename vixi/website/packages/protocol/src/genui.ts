// Live cards (generative UI), schema "vixi-ui/1". Contract: docs/handoffs/genui-done-2026-10-29.md.
// The agent answers with a card spec (JSON, never code) through `ui_show`, moves it through its states with `ui_update`,
// and a click comes back as the user's next turn (one compact text line, `uiActionText`). This file is the one pure layer
// shared by the web, desktop, Capacitor and Expo renderers; python/hermes_cloud/hermes_cloud/hermes_plugin/ui.py mirrors
// `validateCard`, `applyPatch` and `cardText` and both run genui.vectors.json.

import { looksLikeChart } from "./chart-shape.ts";

export const UI_SCHEMA = "vixi-ui/1";
export const UI_TOOLS = { show: "ui_show", update: "ui_update" } as const;

// ── Limits ────────────────────────────────────────────────────────────────────
export const UI_LIMITS = {
  specBytes: 32 * 1024,
  nodes: 200,
  title: 120,
  short: 80, // labels, option titles, column names, ids are shorter (40)
  text: 2000, // text.md, row detail, form help
  summary: 240,
  id: 40,
  listItems: 50,
  tableColumns: 6,
  tableRows: 50,
  options: 12,
  compare: 3,
  fields: 12,
  actions: 4,
  steps: 20,
  hunks: 30,
  hunkLines: 200,
  commits: 40,
  branches: 4,
  depth: 4,
  stats: 4,
  tabs: 5,
  accordion: 8,
  checkItems: 20,
  gallery: 12,
  people: 12,
  slots: 24,
  priceItems: 20,
  guideSteps: 12,
  gridItems: 12,
  columns: 3,
  code: 4000,
} as const;

// ── Types ─────────────────────────────────────────────────────────────────────
export type UiTone = "neutral" | "working" | "success" | "warning" | "danger";
export type UiCardGlyph =
  | "globe" | "terminal" | "code" | "file" | "file-edit" | "search" | "send" | "mail" | "calendar" | "card" | "image"
  | "laptop" | "list" | "sparkle" | "clock" | "home" | "github" | "download" | "wrench" | "chat" | "eye";
export const UI_GLYPHS: readonly UiCardGlyph[] = [
  "globe", "terminal", "code", "file", "file-edit", "search", "send", "mail", "calendar", "card", "image", "laptop",
  "list", "sparkle", "clock", "home", "github", "download", "wrench", "chat", "eye",
];

export interface UiAction {
  id: string;
  label: string;
  /** primary: the one obvious next step (at most one per card). destructive: needs `hold` (hold-to-confirm). */
  style?: "primary" | "secondary" | "destructive";
  /** Hold to confirm. Required for destructive actions; the pressed action is the user's consent for exactly `consent`. */
  hold?: boolean;
  /** What the user agrees to by pressing ("Merge feature into main in ~/demo"). Required with hold. */
  consent?: string;
  disabled?: boolean;
}

export type UiStepStatus = "pending" | "running" | "done" | "failed" | "skipped";
export type UiFieldKind =
  | "text" | "longtext" | "number" | "date" | "time" | "datetime" | "toggle" | "select"
  | "slider" | "rating" | "stepper" | "segmented" | "multiselect";
export type UiCalloutTone = "info" | "success" | "warning" | "danger";
export type UiValueTone = "neutral" | "success" | "warning" | "danger";
export type UiPresence = "online" | "away" | "busy" | "offline";
export type UiHunkChoice = "ours" | "theirs" | "both" | "edit";

export type UiNode =
  | { type: "section"; id?: string; title?: string; children: UiNode[] }
  | { type: "row"; id?: string; icon?: UiCardGlyph; title: string; detail?: string; value?: string; action?: string }
  | { type: "divider"; id?: string }
  | { type: "text"; id?: string; md: string }
  | { type: "keyvalue"; id?: string; items: { k: string; v: string }[] }
  | { type: "list"; id?: string; items: string[]; ordered?: boolean }
  | { type: "table"; id?: string; columns: string[]; rows: string[][] }
  | { type: "image"; id?: string; src: string; alt: string }
  | { type: "graph"; id?: string; /** A ```graph spec ({items}) or a ```chart spec ({type, labels, series}). */ graph: Record<string, unknown> }
  | { type: "progress"; id?: string; steps: { id?: string; label: string; status: UiStepStatus; detail?: string }[] }
  | { type: "timeline"; id?: string; items: { time: string; title: string; detail?: string }[] }
  | { type: "choice"; id: string; label?: string; multi?: boolean; options: { id: string; label: string; detail?: string }[]; value?: string | string[]; action?: string }
  | { type: "compare"; id: string; options: UiCompareOption[]; value?: string; action: string }
  | { type: "form"; id: string; fields: UiField[] }
  | { type: "buttons"; id?: string; actions: UiAction[] }
  | { type: "diff"; id: string; file: string; language?: string; ours_label?: string; theirs_label?: string; hunks: UiHunk[]; resolved?: boolean }
  | { type: "commit_graph"; id?: string; branches: { name: string }[]; commits: UiCommit[] }
  // Numbers
  | { type: "stat"; id?: string; items: { id?: string; label: string; value: string; delta?: string; tone?: UiValueTone; detail?: string }[] }
  | { type: "meter"; id?: string; label: string; value: number; max?: number; display?: string; tone?: UiValueTone; shape?: "bar" | "ring" }
  | { type: "price_breakdown"; id?: string; items: { label: string; amount: string; detail?: string }[]; total: { label?: string; amount: string }; note?: string }
  // Layout (containers: their children are ordinary nodes)
  | { type: "tabs"; id?: string; tabs: { id: string; label: string; children: UiNode[] }[]; value?: string }
  | { type: "accordion"; id?: string; items: { id?: string; title: string; detail?: string; open?: boolean; children: UiNode[] }[] }
  | { type: "columns"; id?: string; columns: { children: UiNode[] }[] }
  | { type: "grid"; id?: string; items: { id?: string; icon?: UiCardGlyph; title: string; value?: string; detail?: string }[] }
  // Content
  | { type: "callout"; id?: string; tone: UiCalloutTone; title?: string; md: string }
  | { type: "quote"; id?: string; text: string; by?: string; source?: string }
  | { type: "code"; id?: string; code: string; language?: string; title?: string }
  | { type: "link"; id?: string; url: string; title: string; description?: string; image?: string }
  | { type: "gallery"; id?: string; layout?: "grid" | "carousel"; items: { src: string; alt: string; caption?: string }[] }
  | { type: "media"; id?: string; kind: "video" | "audio"; src: string; title?: string; poster?: string }
  | { type: "avatar_list"; id?: string; items: { name: string; detail?: string; status?: UiPresence; image?: string }[] }
  | { type: "steps_guide"; id?: string; steps: { title: string; detail?: string; image?: string }[] }
  // Inputs
  | { type: "checklist"; id: string; label?: string; items: { id: string; label: string; detail?: string }[]; value?: string[] }
  | { type: "calendar_slots"; id: string; label?: string; slots: { id: string; day: string; time: string; detail?: string }[]; value?: string; action?: string };

/** The child lists of a container node (section, tabs, accordion, columns); [] for every other node. */
export function uiChildren(n: UiNode): UiNode[][] {
  switch (n.type) {
    case "section": return [n.children];
    case "tabs": return n.tabs.map((t) => t.children);
    case "accordion": return n.items.map((t) => t.children);
    case "columns": return n.columns.map((t) => t.children);
    default: return [];
  }
}
/** Depth-first visit of every node of a card body (containers before their children). */
export function walkNodes(nodes: UiNode[], visit: (n: UiNode) => void): void {
  for (const n of nodes) { visit(n); for (const l of uiChildren(n)) walkNodes(l, visit); }
}

export interface UiCompareOption {
  id: string; title: string; subtitle?: string; price?: string; points?: string[]; recommended?: boolean; image?: string; url?: string;
}
export interface UiField {
  id: string; label: string; kind: UiFieldKind; required?: boolean; placeholder?: string; help?: string;
  min?: number; max?: number; step?: number; maxLength?: number; options?: { id: string; label: string }[];
  /** text kinds: string · number, slider, stepper, rating: number · toggle: boolean · select, segmented: option id · multiselect: option ids. */
  value?: string | number | boolean | string[];
}
export interface UiHunk {
  id: string;
  /** Unchanged lines around the conflict (a few each side). */
  before?: string[]; after?: string[];
  ours: string[]; theirs: string[];
  /** Set once resolved: the choice and, for "edit", the final lines. */
  choice?: UiHunkChoice; lines?: string[];
}
export interface UiCommit {
  id: string; branch: number; message: string; parents?: string[];
  /** The merge commit that does not exist yet: dashed and shimmering until done. */
  pending?: boolean;
}

export interface UiCard {
  schema: typeof UI_SCHEMA;
  title: string;
  subtitle?: string;
  glyph?: UiCardGlyph;
  /** The state badge ("Conflict", "Resolving", "Merged"). */
  state?: string;
  tone?: UiTone;
  /** One line that stands in for the card in notifications, copy, old clients and Telegram/WhatsApp. Required. */
  summary: string;
  body: UiNode[];
  /** Card-level actions (the footer). Same rules as a buttons node. */
  actions?: UiAction[];
  /** Final: no more actions are accepted (the card shows its result). */
  done?: boolean;
}

/** One patch op for ui_update: merge `set` into the node with that id ("$card" is the card itself), or remove it. */
export interface UiPatchOp { id: string; set?: Record<string, unknown>; remove?: boolean }

export interface UiError { code: UiErrorCode; path: string; message: string }
export type UiErrorCode =
  | "bad_schema" | "unknown_type" | "too_big" | "too_many_nodes" | "text_too_long" | "too_many" | "bad_url"
  | "duplicate_id" | "bad_ref" | "multiple_primary" | "destructive_needs_hold" | "missing_summary" | "use_prebuilt"
  | "bad_value" | "too_deep";

// ── Validation ────────────────────────────────────────────────────────────────
const ID_RE = /^[A-Za-z0-9_.:-]{1,40}$/;
const NODE_TYPES = new Set([
  "section", "row", "divider", "text", "keyvalue", "list", "table", "image", "graph", "progress", "timeline", "choice",
  "compare", "form", "buttons", "diff", "commit_graph",
  "stat", "meter", "price_breakdown", "tabs", "accordion", "columns", "grid", "callout", "quote", "code", "link", "gallery",
  "media", "avatar_list", "steps_guide", "checklist", "calendar_slots",
]);
const INPUT_TYPES = new Set(["choice", "compare", "form", "diff", "checklist", "calendar_slots"]);
const STEP_STATUS = new Set(["pending", "running", "done", "failed", "skipped"]);
const FIELD_KINDS = new Set(["text", "longtext", "number", "date", "time", "datetime", "toggle", "select", "slider", "rating", "stepper", "segmented", "multiselect"]);
const OPTION_KINDS = new Set(["select", "segmented", "multiselect"]);
const CALLOUT_TONES = new Set(["info", "success", "warning", "danger"]);
const VALUE_TONES = new Set(["neutral", "success", "warning", "danger"]);
const PRESENCE = new Set(["online", "away", "busy", "offline"]);
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const TONES = new Set(["neutral", "working", "success", "warning", "danger"]);
const STYLES = new Set(["primary", "secondary", "destructive"]);
const CHOICES = new Set(["ours", "theirs", "both", "edit"]);
/** Approvals and permissions are prebuilt cards (approval-card): a live card must not imitate one. */
const APPROVAL_RE = /^(approve|deny|allow( once| always)?|always allow|don'?t allow|reject|grant( access)?|permit)\b/i;
const APPROVAL_TITLE_RE = /\b(approval|permission) (needed|required|request)\b|\ballow (vixi|access)\b/i;
/** Study objects are prebuilt (tavix-* cards): no redrawn quizzes or flashcard decks. */
const STUDY_TITLE_RE = /\b(quiz|flash ?cards?|practice test)\b/i;

/** `https:` links and Vixi file refs (`vixi-file:<id>`) only. */
export function safeUiUrl(u: unknown): boolean {
  if (typeof u !== "string" || u.length > 2048) return false;
  if (/^vixi-file:[A-Za-z0-9_./-]{1,200}$/.test(u)) return !u.includes("..");
  try {
    const p = new URL(u);
    return p.protocol === "https:" && !!p.hostname && !p.username && !p.password;
  } catch { return false; }
}

const utf8Len = (s: string) => new TextEncoder().encode(s).length;

/** Validates a card spec. Returns every problem (path + code + a message the model can act on); [] when valid. */
export function validateCard(spec: unknown): UiError[] {
  const errs: UiError[] = [];
  const err = (code: UiErrorCode, path: string, message: string) => { if (errs.length < 20) errs.push({ code, path, message }); };
  let raw = "";
  try { raw = JSON.stringify(spec) ?? ""; } catch { err("bad_schema", "", "spec must be plain JSON"); return errs; }
  if (utf8Len(raw) > UI_LIMITS.specBytes) { err("too_big", "", `spec is ${utf8Len(raw)} bytes; the limit is ${UI_LIMITS.specBytes}. Put long content in a file and link it.`); return errs; }
  if (!isObj(spec)) { err("bad_schema", "", "spec must be an object"); return errs; }
  const c = spec as Record<string, unknown>;
  if (c.schema !== UI_SCHEMA) err("bad_schema", "schema", `schema must be "${UI_SCHEMA}"`);
  str(c.title, "title", UI_LIMITS.title, true, err);
  str(c.subtitle, "subtitle", UI_LIMITS.title, false, err);
  if (c.glyph !== undefined && !UI_GLYPHS.includes(c.glyph as UiCardGlyph)) err("bad_value", "glyph", `glyph must be one of ${UI_GLYPHS.join(", ")}`);
  str(c.state, "state", 24, false, err);
  if (c.tone !== undefined && !TONES.has(c.tone as string)) err("bad_value", "tone", "tone must be neutral, working, success, warning or danger");
  if (typeof c.summary !== "string" || !c.summary.trim()) err("missing_summary", "summary", "summary (one plain line that stands in for the card) is required");
  else str(c.summary, "summary", UI_LIMITS.summary, true, err);
  if (c.done !== undefined && typeof c.done !== "boolean") err("bad_value", "done", "done must be a boolean");
  if (!Array.isArray(c.body) || c.body.length === 0) { err("bad_schema", "body", "body must be a non-empty array of nodes"); return errs; }

  const ids = new Set<string>();
  const actionIds = new Set<string>();
  const actionRefs: [string, string][] = [];
  let nodes = 0, primaries = 0;
  const addId = (id: unknown, path: string) => {
    if (id === undefined) return;
    if (typeof id !== "string" || !ID_RE.test(id)) { err("bad_value", path, "ids are 1-40 chars of letters, digits, _ . : -"); return; }
    if (ids.has(id) || id === "$card") err("duplicate_id", path, `id "${id}" is used twice`);
    ids.add(id);
  };
  const action = (a: unknown, path: string) => {
    if (!isObj(a)) { err("bad_schema", path, "action must be an object"); return; }
    const x = a as Record<string, unknown>;
    if (typeof x.id !== "string" || !ID_RE.test(x.id)) err("bad_value", `${path}.id`, "action id is required (1-40 chars of letters, digits, _ . : -)");
    else if (actionIds.has(x.id)) err("duplicate_id", `${path}.id`, `action id "${x.id}" is used twice`);
    else actionIds.add(x.id);
    str(x.label, `${path}.label`, 40, true, err);
    if (x.style !== undefined && !STYLES.has(x.style as string)) err("bad_value", `${path}.style`, "style must be primary, secondary or destructive");
    if (x.style === "primary" && !x.disabled) primaries++;
    if (x.style === "destructive" && x.hold !== true) err("destructive_needs_hold", `${path}.hold`, "a destructive action needs hold: true and a consent line");
    if (x.hold === true) str(x.consent, `${path}.consent`, 160, true, err);
    if (typeof x.label === "string" && APPROVAL_RE.test(x.label.trim()))
      err("use_prebuilt", `${path}.label`, "approvals and permissions use the built-in approval card; do not draw your own Approve/Deny. Just call the tool: the user is asked automatically.");
  };
  const actions = (list: unknown, path: string) => {
    if (!Array.isArray(list) || list.length === 0) { err("bad_schema", path, "actions must be a non-empty array"); return; }
    if (list.length > UI_LIMITS.actions) err("too_many", path, `at most ${UI_LIMITS.actions} actions`);
    list.slice(0, UI_LIMITS.actions).forEach((a, i) => action(a, `${path}[${i}]`));
  };

  const node = (n: unknown, path: string, depth: number): void => {
    if (++nodes > UI_LIMITS.nodes) { if (nodes === UI_LIMITS.nodes + 1) err("too_many_nodes", path, `at most ${UI_LIMITS.nodes} nodes`); return; }
    if (!isObj(n)) { err("bad_schema", path, "node must be an object"); return; }
    const x = n as Record<string, unknown>;
    const t = x.type as string;
    if (!NODE_TYPES.has(t)) { err("unknown_type", `${path}.type`, `unknown node type "${String(t)}"; use one of ${[...NODE_TYPES].join(", ")}`); return; }
    if (INPUT_TYPES.has(t) && x.id === undefined) err("bad_value", `${path}.id`, `a ${t} node needs an id (its value is sent back under it)`);
    addId(x.id, `${path}.id`);
    const list = <T,>(v: unknown, p: string, max: number, min = 1): T[] => {
      if (!Array.isArray(v) || v.length < min) { err("bad_schema", p, `${p.split(".").pop()} must be an array with at least ${min} item(s)`); return []; }
      if (v.length > max) err("too_many", p, `at most ${max} items`);
      return v.slice(0, max) as T[];
    };
    const kids = (v: unknown, p: string) => list(v, p, UI_LIMITS.nodes).forEach((ch, i) => node(ch, `${p}[${i}]`, depth + 1));
    const tooDeep = () => { if (depth < UI_LIMITS.depth) return false; err("too_deep", path, `sections nest at most ${UI_LIMITS.depth} deep`); return true; };
    const tone = (v: unknown, p: string) => { if (v !== undefined && !VALUE_TONES.has(v as string)) err("bad_value", p, "tone must be neutral, success, warning or danger"); };
    const img = (v: unknown, p: string, required = false) => { if ((required || v !== undefined) && !safeUiUrl(v)) err("bad_url", p, `${p.split(".").pop()} must be an https: URL or a vixi-file:<id> ref`); };
    const localIds = (items: Record<string, unknown>[], p: string, required: boolean) => {
      const seen = new Set<string>();
      items.forEach((it, i) => {
        if (it?.id === undefined && !required) return;
        if (typeof it?.id !== "string" || !ID_RE.test(it.id) || seen.has(it.id)) err("bad_value", `${p}[${i}].id`, "ids must be unique (1-40 chars)");
        else seen.add(it.id);
      });
    };
    switch (t) {
      case "section":
        str(x.title, `${path}.title`, UI_LIMITS.short, false, err);
        if (depth >= UI_LIMITS.depth) { err("too_deep", path, `sections nest at most ${UI_LIMITS.depth} deep`); return; }
        kids(x.children, `${path}.children`);
        return;
      case "row":
        str(x.title, `${path}.title`, UI_LIMITS.short, true, err);
        str(x.detail, `${path}.detail`, 400, false, err);
        str(x.value, `${path}.value`, 40, false, err);
        if (x.icon !== undefined && !UI_GLYPHS.includes(x.icon as UiCardGlyph)) err("bad_value", `${path}.icon`, `icon must be one of ${UI_GLYPHS.join(", ")}`);
        if (x.action !== undefined) actionRefs.push([String(x.action), `${path}.action`]);
        return;
      case "divider": return;
      case "text": str(x.md, `${path}.md`, UI_LIMITS.text, true, err); return;
      case "keyvalue":
        list<Record<string, unknown>>(x.items, `${path}.items`, UI_LIMITS.listItems).forEach((it, i) => {
          str(it?.k, `${path}.items[${i}].k`, UI_LIMITS.short, true, err); str(it?.v, `${path}.items[${i}].v`, 400, true, err);
        });
        return;
      case "list":
        list(x.items, `${path}.items`, UI_LIMITS.listItems).forEach((it, i) => str(it, `${path}.items[${i}]`, 400, true, err));
        return;
      case "table": {
        const cols = list(x.columns, `${path}.columns`, UI_LIMITS.tableColumns);
        cols.forEach((col, i) => str(col, `${path}.columns[${i}]`, UI_LIMITS.short, true, err));
        list<unknown[]>(x.rows, `${path}.rows`, UI_LIMITS.tableRows).forEach((r, i) => {
          if (!Array.isArray(r) || r.length !== cols.length) { err("bad_schema", `${path}.rows[${i}]`, `each row needs exactly ${cols.length} cells`); return; }
          r.forEach((cell, j) => str(cell, `${path}.rows[${i}][${j}]`, 200, false, err));
        });
        return;
      }
      case "image":
        if (!safeUiUrl(x.src)) err("bad_url", `${path}.src`, "src must be an https: URL or a vixi-file:<id> ref");
        str(x.alt, `${path}.alt`, UI_LIMITS.short * 2, true, err);
        return;
      case "graph":
        // A ```graph spec (items) or any chart shape a ```chart fence draws (looksLikeChart, shared with the chat).
        if (!isObj(x.graph) || !(Array.isArray(x.graph.items) || looksLikeChart(x.graph))) {
          err("bad_schema", `${path}.graph`, "graph is a ```graph spec ({items:[...]}) or a ```chart spec ({type, labels, series})");
        }
        return;
      case "progress":
        list<Record<string, unknown>>(x.steps, `${path}.steps`, UI_LIMITS.steps).forEach((s, i) => {
          str(s?.label, `${path}.steps[${i}].label`, UI_LIMITS.title, true, err);
          str(s?.detail, `${path}.steps[${i}].detail`, 200, false, err);
          if (!STEP_STATUS.has(s?.status as string)) err("bad_value", `${path}.steps[${i}].status`, "status must be pending, running, done, failed or skipped");
        });
        return;
      case "timeline":
        list<Record<string, unknown>>(x.items, `${path}.items`, UI_LIMITS.listItems).forEach((s, i) => {
          str(s?.time, `${path}.items[${i}].time`, 40, true, err); str(s?.title, `${path}.items[${i}].title`, UI_LIMITS.short, true, err);
          str(s?.detail, `${path}.items[${i}].detail`, 200, false, err);
        });
        return;
      case "choice": {
        str(x.label, `${path}.label`, UI_LIMITS.short, false, err);
        const opts = list<Record<string, unknown>>(x.options, `${path}.options`, UI_LIMITS.options, 2);
        const oids = new Set<string>();
        opts.forEach((o, i) => {
          str(o?.label, `${path}.options[${i}].label`, UI_LIMITS.short, true, err); str(o?.detail, `${path}.options[${i}].detail`, 200, false, err);
          if (typeof o?.id !== "string" || !ID_RE.test(o.id) || oids.has(o.id)) err("bad_value", `${path}.options[${i}].id`, "option ids must be unique (1-40 chars)");
          else oids.add(o.id);
        });
        if (x.action !== undefined) actionRefs.push([String(x.action), `${path}.action`]);
        return;
      }
      case "compare": {
        const opts = list<Record<string, unknown>>(x.options, `${path}.options`, UI_LIMITS.compare, 2);
        let rec = 0;
        const oids = new Set<string>();
        opts.forEach((o, i) => {
          const p = `${path}.options[${i}]`;
          if (typeof o?.id !== "string" || !ID_RE.test(o.id) || oids.has(o.id)) err("bad_value", `${p}.id`, "option ids must be unique (1-40 chars)");
          else oids.add(o.id);
          str(o?.title, `${p}.title`, UI_LIMITS.short, true, err); str(o?.subtitle, `${p}.subtitle`, UI_LIMITS.short, false, err);
          str(o?.price, `${p}.price`, 24, false, err);
          if (o?.points !== undefined) list(o.points, `${p}.points`, 6).forEach((pt, j) => str(pt, `${p}.points[${j}]`, 120, true, err));
          if (o?.image !== undefined && !safeUiUrl(o.image)) err("bad_url", `${p}.image`, "image must be an https: URL or a vixi-file:<id> ref");
          if (o?.url !== undefined && !safeUiUrl(o.url)) err("bad_url", `${p}.url`, "url must be an https: URL");
          if (o?.recommended) rec++;
        });
        if (rec > 1) err("bad_value", `${path}.options`, "at most one option is recommended");
        if (typeof x.action !== "string") err("bad_ref", `${path}.action`, "compare needs action: the action id sent when an option is picked");
        else actionRefs.push([x.action, `${path}.action`]);
        return;
      }
      case "form":
        list<Record<string, unknown>>(x.fields, `${path}.fields`, UI_LIMITS.fields).forEach((f, i) => {
          const p = `${path}.fields[${i}]`;
          addId(f?.id, `${p}.id`);
          if (f?.id === undefined) err("bad_value", `${p}.id`, "every field needs an id");
          str(f?.label, `${p}.label`, UI_LIMITS.short, true, err); str(f?.placeholder, `${p}.placeholder`, UI_LIMITS.short, false, err);
          str(f?.help, `${p}.help`, 200, false, err);
          if (!FIELD_KINDS.has(f?.kind as string)) err("bad_value", `${p}.kind`, `kind must be one of ${[...FIELD_KINDS].join(", ")}`);
          if (OPTION_KINDS.has(f?.kind as string)) list<Record<string, unknown>>(f.options, `${p}.options`, f.kind === "segmented" ? 4 : UI_LIMITS.options, f.kind === "segmented" ? 2 : 1).forEach((o, j) => {
            str(o?.label, `${p}.options[${j}].label`, UI_LIMITS.short, true, err);
            if (typeof o?.id !== "string" || !ID_RE.test(o.id)) err("bad_value", `${p}.options[${j}].id`, "option ids are 1-40 chars");
          });
          if (f?.kind === "slider" && !(isNum(f.min) && isNum(f.max) && f.min < f.max)) err("bad_value", `${p}.min`, "a slider needs numeric min and max (min < max)");
          if ((f?.kind === "slider" || f?.kind === "stepper") && f.step !== undefined && !(isNum(f.step) && f.step > 0)) err("bad_value", `${p}.step`, "step must be a number above 0");
          if (f?.kind === "rating" && f.max !== undefined && !(Number.isInteger(f.max) && (f.max as number) >= 3 && (f.max as number) <= 10)) err("bad_value", `${p}.max`, "a rating has 3 to 10 stars (max; 5 by default)");
          if ((f?.kind === "slider" || f?.kind === "stepper" || f?.kind === "rating") && f.value !== undefined && !isNum(f.value)) err("bad_value", `${p}.value`, `a ${f.kind} value is a number`);
          if (f?.kind === "multiselect" && f.value !== undefined && !(Array.isArray(f.value) && f.value.every((v) => typeof v === "string"))) err("bad_value", `${p}.value`, "a multiselect value is a list of option ids");
          if (typeof f?.value === "string") str(f.value, `${p}.value`, UI_LIMITS.text, false, err);
        });
        return;
      case "buttons": actions(x.actions, `${path}.actions`); return;
      case "diff": {
        str(x.file, `${path}.file`, 200, true, err); str(x.language, `${path}.language`, 24, false, err);
        str(x.ours_label, `${path}.ours_label`, 40, false, err); str(x.theirs_label, `${path}.theirs_label`, 40, false, err);
        const hids = new Set<string>();
        list<Record<string, unknown>>(x.hunks, `${path}.hunks`, UI_LIMITS.hunks).forEach((h, i) => {
          const p = `${path}.hunks[${i}]`;
          if (typeof h?.id !== "string" || !ID_RE.test(h.id) || hids.has(h.id)) err("bad_value", `${p}.id`, "hunk ids must be unique (1-40 chars)");
          else hids.add(h.id);
          for (const k of ["ours", "theirs", "before", "after", "lines"] as const) {
            const v = h?.[k];
            if (v === undefined && (k !== "ours" && k !== "theirs")) continue;
            if (!Array.isArray(v)) { err("bad_schema", `${p}.${k}`, `${k} must be an array of lines`); continue; }
            if (v.length > UI_LIMITS.hunkLines) err("too_many", `${p}.${k}`, `at most ${UI_LIMITS.hunkLines} lines`);
            v.slice(0, UI_LIMITS.hunkLines).forEach((l, j) => str(l, `${p}.${k}[${j}]`, 400, false, err, true));
          }
          if (h?.choice !== undefined && !CHOICES.has(h.choice as string)) err("bad_value", `${p}.choice`, "choice must be ours, theirs, both or edit");
        });
        return;
      }
      case "commit_graph": {
        const br = list<Record<string, unknown>>(x.branches, `${path}.branches`, UI_LIMITS.branches);
        br.forEach((b, i) => str(b?.name, `${path}.branches[${i}].name`, UI_LIMITS.short, true, err));
        const seen = new Set<string>();
        list<Record<string, unknown>>(x.commits, `${path}.commits`, UI_LIMITS.commits).forEach((cm, i) => {
          const p = `${path}.commits[${i}]`;
          if (typeof cm?.id !== "string" || !ID_RE.test(cm.id)) err("bad_value", `${p}.id`, "commit ids are 1-40 chars (short shas)");
          if (typeof cm?.branch !== "number" || !Number.isInteger(cm.branch) || cm.branch < 0 || cm.branch >= br.length) err("bad_ref", `${p}.branch`, "branch is an index into branches");
          str(cm?.message, `${p}.message`, UI_LIMITS.short, true, err);
          if (cm?.parents !== undefined) {
            if (!Array.isArray(cm.parents) || cm.parents.length > 2) err("bad_schema", `${p}.parents`, "parents is a list of at most 2 earlier commit ids");
            else for (const par of cm.parents) if (!seen.has(par as string)) err("bad_ref", `${p}.parents`, `parent "${String(par)}" must be an earlier commit in the list (oldest first)`);
          }
          if (typeof cm?.id === "string") seen.add(cm.id);
        });
        return;
      }
      case "stat": {
        const items = list<Record<string, unknown>>(x.items, `${path}.items`, UI_LIMITS.stats);
        localIds(items, `${path}.items`, false);
        items.forEach((it, i) => {
          const p = `${path}.items[${i}]`;
          str(it?.label, `${p}.label`, 40, true, err); str(it?.value, `${p}.value`, 24, true, err);
          str(it?.delta, `${p}.delta`, 24, false, err); str(it?.detail, `${p}.detail`, UI_LIMITS.short, false, err);
          tone(it?.tone, `${p}.tone`);
        });
        return;
      }
      case "meter":
        str(x.label, `${path}.label`, UI_LIMITS.short, true, err); str(x.display, `${path}.display`, 40, false, err);
        if (x.max !== undefined && !(isNum(x.max) && x.max > 0)) err("bad_value", `${path}.max`, "max must be a number above 0 (100 by default)");
        if (!isNum(x.value) || x.value < 0 || x.value > (isNum(x.max) && x.max > 0 ? x.max : 100)) err("bad_value", `${path}.value`, "value must be a number from 0 to max");
        tone(x.tone, `${path}.tone`);
        if (x.shape !== undefined && x.shape !== "bar" && x.shape !== "ring") err("bad_value", `${path}.shape`, "shape must be bar or ring");
        return;
      case "price_breakdown":
        list<Record<string, unknown>>(x.items, `${path}.items`, UI_LIMITS.priceItems).forEach((it, i) => {
          const p = `${path}.items[${i}]`;
          str(it?.label, `${p}.label`, UI_LIMITS.short, true, err); str(it?.amount, `${p}.amount`, 24, true, err); str(it?.detail, `${p}.detail`, 120, false, err);
        });
        if (!isObj(x.total)) err("bad_schema", `${path}.total`, "total is {label?, amount}");
        else { str(x.total.label, `${path}.total.label`, 40, false, err); str(x.total.amount, `${path}.total.amount`, 24, true, err); }
        str(x.note, `${path}.note`, 200, false, err);
        return;
      case "tabs": {
        if (tooDeep()) return;
        const tabs = list<Record<string, unknown>>(x.tabs, `${path}.tabs`, UI_LIMITS.tabs, 2);
        localIds(tabs, `${path}.tabs`, true);
        tabs.forEach((tb, i) => { str(tb?.label, `${path}.tabs[${i}].label`, 24, true, err); kids(tb?.children, `${path}.tabs[${i}].children`); });
        if (x.value !== undefined && !tabs.some((tb) => tb?.id === x.value)) err("bad_ref", `${path}.value`, "value must be the id of one of the tabs");
        return;
      }
      case "accordion": {
        if (tooDeep()) return;
        const items = list<Record<string, unknown>>(x.items, `${path}.items`, UI_LIMITS.accordion);
        localIds(items, `${path}.items`, false);
        items.forEach((it, i) => {
          str(it?.title, `${path}.items[${i}].title`, UI_LIMITS.short, true, err); str(it?.detail, `${path}.items[${i}].detail`, UI_LIMITS.short, false, err);
          kids(it?.children, `${path}.items[${i}].children`);
        });
        return;
      }
      case "columns":
        if (tooDeep()) return;
        list<Record<string, unknown>>(x.columns, `${path}.columns`, UI_LIMITS.columns, 2).forEach((col, i) => kids(col?.children, `${path}.columns[${i}].children`));
        return;
      case "grid": {
        const items = list<Record<string, unknown>>(x.items, `${path}.items`, UI_LIMITS.gridItems);
        localIds(items, `${path}.items`, false);
        items.forEach((it, i) => {
          const p = `${path}.items[${i}]`;
          str(it?.title, `${p}.title`, 40, true, err); str(it?.value, `${p}.value`, 24, false, err); str(it?.detail, `${p}.detail`, UI_LIMITS.short, false, err);
          if (it?.icon !== undefined && !UI_GLYPHS.includes(it.icon as UiCardGlyph)) err("bad_value", `${p}.icon`, `icon must be one of ${UI_GLYPHS.join(", ")}`);
        });
        return;
      }
      case "callout":
        if (!CALLOUT_TONES.has(x.tone as string)) err("bad_value", `${path}.tone`, "tone must be info, success, warning or danger");
        str(x.title, `${path}.title`, UI_LIMITS.short, false, err); str(x.md, `${path}.md`, 600, true, err);
        return;
      case "quote":
        str(x.text, `${path}.text`, 600, true, err); str(x.by, `${path}.by`, UI_LIMITS.short, false, err); str(x.source, `${path}.source`, UI_LIMITS.short, false, err);
        return;
      case "code":
        str(x.code, `${path}.code`, UI_LIMITS.code, true, err); str(x.language, `${path}.language`, 24, false, err); str(x.title, `${path}.title`, UI_LIMITS.short, false, err);
        return;
      case "link":
        if (!safeUiUrl(x.url) || !String(x.url).startsWith("https:")) err("bad_url", `${path}.url`, "url must be an https: URL");
        str(x.title, `${path}.title`, UI_LIMITS.title, true, err); str(x.description, `${path}.description`, 200, false, err);
        img(x.image, `${path}.image`);
        return;
      case "gallery":
        if (x.layout !== undefined && x.layout !== "grid" && x.layout !== "carousel") err("bad_value", `${path}.layout`, "layout must be grid or carousel");
        list<Record<string, unknown>>(x.items, `${path}.items`, UI_LIMITS.gallery).forEach((it, i) => {
          const p = `${path}.items[${i}]`;
          img(it?.src, `${p}.src`, true); str(it?.alt, `${p}.alt`, UI_LIMITS.short * 2, true, err); str(it?.caption, `${p}.caption`, UI_LIMITS.short, false, err);
        });
        return;
      case "media":
        if (x.kind !== "video" && x.kind !== "audio") err("bad_value", `${path}.kind`, "kind must be video or audio");
        img(x.src, `${path}.src`, true); img(x.poster, `${path}.poster`);
        str(x.title, `${path}.title`, UI_LIMITS.short, false, err);
        return;
      case "avatar_list":
        list<Record<string, unknown>>(x.items, `${path}.items`, UI_LIMITS.people).forEach((it, i) => {
          const p = `${path}.items[${i}]`;
          str(it?.name, `${p}.name`, UI_LIMITS.short, true, err); str(it?.detail, `${p}.detail`, 120, false, err);
          if (it?.status !== undefined && !PRESENCE.has(it.status as string)) err("bad_value", `${p}.status`, "status must be online, away, busy or offline");
          img(it?.image, `${p}.image`);
        });
        return;
      case "steps_guide":
        list<Record<string, unknown>>(x.steps, `${path}.steps`, UI_LIMITS.guideSteps).forEach((it, i) => {
          const p = `${path}.steps[${i}]`;
          str(it?.title, `${p}.title`, UI_LIMITS.title, true, err); str(it?.detail, `${p}.detail`, 400, false, err); img(it?.image, `${p}.image`);
        });
        return;
      case "checklist": {
        str(x.label, `${path}.label`, UI_LIMITS.short, false, err);
        const items = list<Record<string, unknown>>(x.items, `${path}.items`, UI_LIMITS.checkItems);
        localIds(items, `${path}.items`, true);
        items.forEach((it, i) => { str(it?.label, `${path}.items[${i}].label`, 120, true, err); str(it?.detail, `${path}.items[${i}].detail`, 200, false, err); });
        if (x.value !== undefined && !(Array.isArray(x.value) && x.value.every((v) => items.some((it) => it?.id === v)))) err("bad_ref", `${path}.value`, "value is the list of checked item ids");
        return;
      }
      case "calendar_slots": {
        str(x.label, `${path}.label`, UI_LIMITS.short, false, err);
        const slots = list<Record<string, unknown>>(x.slots, `${path}.slots`, UI_LIMITS.slots);
        localIds(slots, `${path}.slots`, true);
        slots.forEach((sl, i) => {
          const p = `${path}.slots[${i}]`;
          str(sl?.day, `${p}.day`, 40, true, err); str(sl?.time, `${p}.time`, 24, true, err); str(sl?.detail, `${p}.detail`, UI_LIMITS.short, false, err);
        });
        if (x.value !== undefined && !slots.some((sl) => sl?.id === x.value)) err("bad_ref", `${path}.value`, "value must be the id of one of the slots");
        if (x.action !== undefined) actionRefs.push([String(x.action), `${path}.action`]);
        return;
      }
    }
  };
  (c.body as unknown[]).forEach((n, i) => node(n, `body[${i}]`, 0));
  if (c.actions !== undefined) actions(c.actions, "actions");
  for (const [ref, path] of actionRefs) if (!actionIds.has(ref)) err("bad_ref", path, `action "${ref}" is not defined; add it to actions (card or a buttons node)`);
  if (primaries > 1) err("multiple_primary", "actions", "one primary action at a time; make the others secondary");
  if (typeof c.title === "string" && (APPROVAL_TITLE_RE.test(c.title) || STUDY_TITLE_RE.test(c.title)))
    err("use_prebuilt", "title", "approvals, permissions, quizzes and flashcards have built-in cards: call their tool (make_quiz, make_flashcards) or just run the action and let the approval card ask");
  return errs;
}

function isObj(v: unknown): v is Record<string, unknown> { return typeof v === "object" && v !== null && !Array.isArray(v); }
function str(v: unknown, path: string, max: number, required: boolean, err: (c: UiErrorCode, p: string, m: string) => void, allowEmpty = false) {
  if (v === undefined || v === null) { if (required) err("bad_schema", path, `${path.split(".").pop()} is required`); return; }
  if (typeof v !== "string") { err("bad_schema", path, "must be a string"); return; }
  if (required && !allowEmpty && !v.trim()) err("bad_schema", path, "must not be empty");
  if (v.length > max) err("text_too_long", path, `at most ${max} characters (got ${v.length})`);
}

// ── Patches and the card reducer ──────────────────────────────────────────────
/** Applies ui_update patch ops to a spec (pure; returns a new spec). Unknown ids are errors (bad_ref). */
export function applyPatch(spec: UiCard, ops: UiPatchOp[]): { spec: UiCard; errors: UiError[] } {
  const out = structuredClone(spec) as UiCard;
  const errors: UiError[] = [];
  ops.forEach((op, i) => {
    if (!isObj(op) || typeof op.id !== "string") { errors.push({ code: "bad_schema", path: `patch[${i}]`, message: "each op is {id, set} or {id, remove: true}" }); return; }
    if (op.id === "$card") {
      if (op.remove) { errors.push({ code: "bad_value", path: `patch[${i}]`, message: "the card itself cannot be removed" }); return; }
      Object.assign(out, stripKeys(op.set, ["schema", "body"]));
      return;
    }
    const hit = findNode(out.body, op.id) ?? findItem(out, op.id);
    if (!hit) { errors.push({ code: "bad_ref", path: `patch[${i}].id`, message: `no node, field, step, hunk or action with id "${op.id}"` }); return; }
    if (op.remove) hit.list.splice(hit.index, 1);
    else if (isObj(op.set)) Object.assign(hit.list[hit.index] as object, stripKeys(op.set, ["type", "id"]));
  });
  return { spec: out, errors };
}
function stripKeys(v: unknown, keys: string[]): Record<string, unknown> {
  if (!isObj(v)) return {};
  const o = { ...v };
  for (const k of keys) delete o[k];
  return o;
}
type Hit = { list: unknown[]; index: number };
function findNode(list: UiNode[], id: string): Hit | null {
  for (let i = 0; i < list.length; i++) {
    const n = list[i]!;
    if (n.id === id) return { list, index: i };
    for (const l of uiChildren(n)) { const h = findNode(l, id); if (h) return h; }
  }
  return null;
}
/** Ids inside nodes: progress steps, form fields, diff hunks, actions (card or buttons), and the items, tabs and slots
 *  of the newer nodes (stat, grid, accordion, checklist, tabs, calendar_slots). */
const ITEM_KEYS = ["steps", "fields", "hunks", "actions", "items", "tabs", "slots"] as const;
function findItem(card: UiCard, id: string): Hit | null {
  const inList = (l: unknown[] | undefined): Hit | null => {
    if (!l) return null;
    const i = l.findIndex((x) => isObj(x) && (x as { id?: unknown }).id === id);
    return i >= 0 ? { list: l, index: i } : null;
  };
  const r = inList(card.actions);
  if (r) return r;
  const walk = (ns: UiNode[]): Hit | null => {
    for (const n of ns) {
      for (const k of ITEM_KEYS) { const l = (n as Record<string, unknown>)[k]; const h = Array.isArray(l) ? inList(l) : null; if (h) return h; }
      for (const l of uiChildren(n)) { const h = walk(l); if (h) return h; }
    }
    return null;
  };
  return walk(card.body);
}

export interface UiCardState {
  cardId: string;
  version: number;
  spec: UiCard;
  /** The tool call that showed the card (where it renders in the thread). */
  callId: string;
  /** Ids of the ui_update calls folded into it (rendered as nothing). */
  updates: string[];
}
/** Anything with a tool call's shape (ToolCall from @hermes/client, the mobile ToolCall, transcript rows). */
export interface UiCallLike { id: string; name: string; args?: Record<string, unknown> | null; result?: { json?: unknown; text?: string } | null; status?: string }

function resultJson(c: UiCallLike): Record<string, unknown> | null {
  const j = c.result?.json ?? (c.result?.text ? safeParse(c.result.text) : null);
  return isObj(j) ? j : null;
}
function safeParse(s: string): unknown { try { return JSON.parse(s); } catch { return null; } }

/**
 * Folds every ui_show / ui_update call of a session (oldest first) into the latest state of each card. The server
 * returns the full resolved spec in each result, so a result wins; before the result lands (live streaming) the
 * args are used (ui_show spec, or the patch applied to the previous version).
 */
export function foldCards(calls: Iterable<UiCallLike>): Map<string, UiCardState> {
  const cards = new Map<string, UiCardState>();
  for (const c of calls) {
    if (c.name !== UI_TOOLS.show && c.name !== UI_TOOLS.update) continue;
    const r = resultJson(c);
    if (r && r.ok === false) continue;
    const args = c.args ?? {};
    if (c.name === UI_TOOLS.show) {
      const spec = (isObj(r?.spec) ? r!.spec : args.spec) as unknown as UiCard | undefined;
      const id = (typeof r?.card_id === "string" ? r.card_id : undefined) ?? `pending:${c.id}`;
      if (!spec || !isObj(spec)) continue;
      cards.set(id, { cardId: id, version: num(r?.version) ?? 1, spec, callId: c.id, updates: [] });
      continue;
    }
    const id = typeof args.card_id === "string" ? args.card_id : typeof r?.card_id === "string" ? r.card_id : "";
    const prev = cards.get(id);
    if (!prev) continue;
    prev.updates.push(c.id);
    if (isObj(r?.spec)) { prev.spec = r!.spec as unknown as UiCard; prev.version = num(r!.version) ?? prev.version + 1; continue; }
    // Live: show the update before its result arrives.
    let spec = isObj(args.spec) ? (args.spec as unknown as UiCard) : prev.spec;
    if (Array.isArray(args.patch)) spec = applyPatch(spec, args.patch as UiPatchOp[]).spec;
    if (typeof args.state === "string" || typeof args.tone === "string") spec = { ...spec, ...(typeof args.state === "string" ? { state: args.state } : {}), ...(typeof args.tone === "string" ? { tone: args.tone as UiTone } : {}) };
    prev.spec = spec;
  }
  return cards;
}
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

/** The card a ui_show call renders (by call id), and the update calls that render nothing. */
export function cardIndex(cards: Map<string, UiCardState>): { byCall: Map<string, UiCardState>; hidden: Set<string> } {
  const byCall = new Map<string, UiCardState>();
  const hidden = new Set<string>();
  for (const s of cards.values()) { byCall.set(s.callId, s); for (const u of s.updates) hidden.add(u); }
  return { byCall, hidden };
}

// ── Actions back to the agent ─────────────────────────────────────────────────
export interface UiActionMessage { type: "ui_action"; card_id: string; version: number; action_id: string; label: string; values: Record<string, unknown> }

/** All input values of a card (choice, compare, form fields, diff hunk choices), keyed by node / field id. */
export function defaultValues(spec: UiCard): Record<string, unknown> {
  const v: Record<string, unknown> = {};
  walkNodes(spec.body, (n) => {
    if ((n.type === "choice" || n.type === "compare" || n.type === "checklist" || n.type === "calendar_slots") && n.value !== undefined) v[n.id] = n.value;
    else if (n.type === "form") for (const f of n.fields) {
      if (f.value !== undefined) v[f.id] = f.value;
      // A slider or stepper always shows a number: what is shown is what is sent.
      else if (f.kind === "slider" || f.kind === "stepper") v[f.id] = f.min ?? 0;
    }
    else if (n.type === "diff") {
      const h: Record<string, unknown> = {};
      for (const x of n.hunks) if (x.choice) h[x.id] = x.choice === "edit" ? { choice: "edit", lines: x.lines ?? [] } : x.choice;
      if (Object.keys(h).length) v[n.id] = h;
    }
  });
  return v;
}

/** Every action a card offers (card footer + buttons nodes), in order. */
export function cardActions(spec: UiCard): UiAction[] {
  const out: UiAction[] = [];
  walkNodes(spec.body, (n) => { if (n.type === "buttons") out.push(...n.actions); });
  out.push(...(spec.actions ?? []));
  return out;
}

/** Input validation (client-side, before a primary or hold action is sent): field or node id -> message key. */
export function formErrors(spec: UiCard, values: Record<string, unknown>): Record<string, "required" | "number" | "min" | "max" | "tooLong" | "option"> {
  const out: Record<string, "required" | "number" | "min" | "max" | "tooLong" | "option"> = {};
  walkNodes(spec.body, (n) => {
    // A time picker with no action of its own is answered by the card's primary action: that needs a pick.
    if (n.type === "calendar_slots" && !n.action && (values[n.id] === undefined || values[n.id] === null)) out[n.id] = "required";
    if (n.type !== "form") return;
    for (const f of n.fields) {
      const v = values[f.id];
      const empty = v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0);
      if (empty) { if (f.required && f.kind !== "toggle") out[f.id] = "required"; continue; }
      if (f.kind === "number" || f.kind === "slider" || f.kind === "stepper" || f.kind === "rating") {
        const x = typeof v === "number" ? v : Number(v);
        const min = f.kind === "rating" ? 1 : f.min, max = f.kind === "rating" ? f.max ?? 5 : f.max;
        if (!Number.isFinite(x)) out[f.id] = "number";
        else if (min !== undefined && x < min) out[f.id] = "min";
        else if (max !== undefined && x > max) out[f.id] = "max";
      } else if (f.kind === "select" || f.kind === "segmented") {
        if (!f.options?.some((o) => o.id === v)) out[f.id] = "option";
      } else if (f.kind === "multiselect") {
        if (!Array.isArray(v) || !v.every((x) => f.options?.some((o) => o.id === x))) out[f.id] = "option";
      } else if (typeof v === "string" && v.length > (f.maxLength ?? UI_LIMITS.text)) out[f.id] = "tooLong";
    }
  });
  return out;
}

const VALUES_MAX = 6000;
/**
 * The user message a click sends: one line the agent reads as-is, and the clients parse back into a chip.
 *   [card c_8f2a v3] user pressed "Merge pull request" (merge) with {"files":{"auth.ts":"both"}}
 */
export function uiActionText(a: Omit<UiActionMessage, "type">): string {
  const label = a.label.replace(/["\n\r]/g, "'").slice(0, 60);
  let vals = Object.keys(a.values).length ? JSON.stringify(a.values) : "";
  if (vals.length > VALUES_MAX) vals = JSON.stringify({ truncated: true });
  return `[card ${a.card_id} v${a.version}] user pressed "${label}" (${a.action_id})${vals ? ` with ${vals}` : ""}`;
}
const ACTION_RE = /^\[card ([A-Za-z0-9_.:-]{1,64}) v(\d{1,6})\] user pressed "([^"\n]*)" \(([A-Za-z0-9_.:-]{1,40})\)(?: with (\{[\s\S]*\}))?\s*$/;
export function parseUiAction(text: string): UiActionMessage | null {
  const m = ACTION_RE.exec(text.trim());
  if (!m) return null;
  let values: Record<string, unknown> = {};
  if (m[5]) { const p = safeParse(m[5]); if (!isObj(p)) return null; values = p; }
  return { type: "ui_action", card_id: m[1]!, version: Number(m[2]), action_id: m[4]!, label: m[3]!, values };
}

/** The chip a sent action shows in the thread: "MacBook Air M3" (a pick), "Resolve · auth.ts: Keep both" (a diff). */
export function actionChipText(a: UiActionMessage, spec?: UiCard): string {
  const bits: string[] = [];
  let picked: string | undefined;
  for (const [k, v] of Object.entries(a.values)) {
    if (bits.length >= 2) break;
    const node = spec ? findInput(spec.body, k) : undefined;
    if (node?.type === "checklist" && Array.isArray(v)) bits.push(`${v.length}/${node.items.length}`);
    else if (node && (node.type === "choice" || node.type === "compare" || node.type === "calendar_slots")) {
      const ids = Array.isArray(v) ? v : [v];
      const opts = node.type === "choice" ? node.options.map((o) => ({ id: o.id, l: o.label }))
        : node.type === "compare" ? node.options.map((o) => ({ id: o.id, l: o.title })) : node.slots.map((o) => ({ id: o.id, l: `${o.day} ${o.time}` }));
      const label = ids.map((i) => opts.find((o) => o.id === i)?.l ?? String(i)).join(", ");
      if (node.action === a.action_id) picked = label; else bits.push(label);
    } else if (node?.type === "diff" && isObj(v)) {
      const file = node.file.split("/").pop() ?? node.file;
      const words = [...new Set(Object.values(v).map((c) => HUNK_WORD[(typeof c === "string" ? c : (c as { choice?: string })?.choice) ?? ""] ?? "…"))];
      bits.push(`${file}: ${words.length === 1 ? words[0] : `${Object.keys(v).length} resolved`}`);
    } else if (typeof v === "string" || typeof v === "number") bits.push(String(v));
  }
  // Tapping an option sends the node's action: the option is what the user chose, not the action's generic label.
  if (picked) return picked.slice(0, 120);
  const tail = bits.join(" · ");
  return (tail ? `${a.label} · ${tail}` : a.label).slice(0, 120);
}
const HUNK_WORD: Record<string, string> = { ours: "Keep mine", theirs: "Keep theirs", both: "Keep both", edit: "Edited" };
function findInput(ns: UiNode[], id: string): UiNode | undefined {
  for (const n of ns) {
    if (n.id === id) return n;
    for (const l of uiChildren(n)) { const f = findInput(l, id); if (f) return f; }
  }
  return undefined;
}

/** Can this action be pressed on this version? Stale (the card moved on) or final cards refuse. */
export function actionState(card: UiCardState | undefined, version: number): "ok" | "stale" | "done" | "missing" {
  if (!card) return "missing";
  if (card.spec.done) return "done";
  return card.version === version ? "ok" : "stale";
}

// ── Text fallback (notifications, copy, old clients, Telegram / WhatsApp) ────
export interface UiTextOption { n: number; action_id: string; label: string; hold: boolean; values?: Record<string, unknown> }

/**
 * The card as plain text plus numbered options. A choice/compare option becomes its own number (it sends the node's
 * action with that option picked); buttons follow. Destructive (hold) actions need "<n> yes".
 */
export function cardText(spec: UiCard): { text: string; options: UiTextOption[] } {
  const lines: string[] = [];
  const options: UiTextOption[] = [];
  const head = `${spec.title}${spec.state ? ` (${spec.state})` : ""}`;
  lines.push(head);
  if (spec.summary) lines.push(spec.summary);
  const acts = new Map(cardActions(spec).map((a) => [a.id, a]));
  const used = new Set<string>();
  const walk = (ns: UiNode[]) => {
    for (const n of ns) {
      switch (n.type) {
        case "section": if (n.title) lines.push(`${n.title}:`); walk(n.children); break;
        case "row": lines.push(`- ${n.title}${n.value ? `: ${n.value}` : ""}${n.detail ? ` (${n.detail})` : ""}`); break;
        case "text": lines.push(n.md); break;
        case "keyvalue": for (const it of n.items) lines.push(`${it.k}: ${it.v}`); break;
        case "list": n.items.forEach((it, i) => lines.push(n.ordered ? `${i + 1}. ${it}` : `- ${it}`)); break;
        case "table": lines.push(n.columns.join(" | ")); for (const r of n.rows.slice(0, 10)) lines.push(r.join(" | ")); break;
        case "progress": for (const s of n.steps) lines.push(`${STEP_MARK[s.status]} ${s.label}`); break;
        case "timeline": for (const s of n.items) lines.push(`${s.time} ${s.title}`); break;
        case "diff": lines.push(`- ${n.file}: ${n.hunks.length} conflict${n.hunks.length === 1 ? "" : "s"}${n.resolved ? " (resolved)" : ""}`); break;
        case "commit_graph": break;
        case "image": lines.push(`[${n.alt}]`); break;
        case "form": for (const f of n.fields) lines.push(`- ${f.label}${f.value !== undefined ? `: ${String(f.value)}` : ""}`); break;
        case "stat": for (const it of n.items) lines.push(`${it.label}: ${it.value}${it.delta ? ` (${it.delta})` : ""}`); break;
        case "meter": lines.push(`${n.label}: ${n.display ? n.display : `${String(n.value)}/${String(n.max ?? 100)}`}`); break;
        case "price_breakdown":
          for (const it of n.items) lines.push(`${it.label}: ${it.amount}`);
          lines.push(`${n.total.label ? n.total.label : "Total"}: ${n.total.amount}`);
          break;
        case "tabs": for (const tb of n.tabs) { lines.push(`${tb.label}:`); walk(tb.children); } break;
        case "accordion": for (const it of n.items) { lines.push(`${it.title}:`); walk(it.children); } break;
        case "columns": for (const col of n.columns) walk(col.children); break;
        case "grid": for (const it of n.items) lines.push(`- ${it.title}${it.value ? `: ${it.value}` : ""}`); break;
        case "callout": lines.push(`${n.title ? `${n.title}: ` : ""}${n.md}`); break;
        case "quote": lines.push(`"${n.text}"${n.by ? ` (${n.by})` : ""}`); break;
        case "code": lines.push(n.code); break;
        case "link": lines.push(`${n.title}: ${n.url}`); break;
        case "gallery": for (const it of n.items) lines.push(`[${it.caption ? it.caption : it.alt}]`); break;
        case "media": lines.push(`[${n.title ? n.title : n.kind}]`); break;
        case "avatar_list": for (const it of n.items) lines.push(`- ${it.name}${it.detail ? ` (${it.detail})` : ""}`); break;
        case "steps_guide": n.steps.forEach((it, i) => lines.push(`Step ${i + 1}: ${it.title}${it.detail ? ` (${it.detail})` : ""}`)); break;
        case "checklist": { const on = new Set(n.value ?? []); for (const it of n.items) lines.push(`[${on.has(it.id) ? "x" : " "}] ${it.label}`); break; }
        case "choice":
        case "compare":
        case "calendar_slots": {
          const act = !spec.done && n.action ? acts.get(n.action) : undefined;
          if (!act) { if (n.type === "calendar_slots") for (const o of n.slots) lines.push(`- ${o.day} ${o.time}`); break; }
          used.add(act.id);
          const opts = n.type === "choice" ? n.options.map((o) => ({ id: o.id, label: o.label }))
            : n.type === "calendar_slots" ? n.slots.map((o) => ({ id: o.id, label: `${o.day} ${o.time}` }))
            : n.options.map((o) => ({ id: o.id, label: `${o.title}${o.price ? ` ${o.price}` : ""}${o.recommended ? " (recommended)" : ""}` }));
          for (const o of opts) options.push({ n: options.length + 1, action_id: act.id, label: o.label, hold: !!act.hold, values: { [n.id]: n.type === "choice" && n.multi ? [o.id] : o.id } });
          break;
        }
        default: break;
      }
    }
  };
  walk(spec.body);
  if (!spec.done) for (const a of cardActions(spec)) {
    if (used.has(a.id) || a.disabled) continue;
    options.push({ n: options.length + 1, action_id: a.id, label: a.label, hold: !!a.hold });
  }
  for (const o of options) lines.push(`${o.n}. ${o.label}${o.hold ? ` (reply "${o.n} yes" to confirm)` : ""}`);
  return { text: lines.join("\n"), options };
}
/** One node as plain text lines (what cardText writes for it): the stand-in a renderer shows for a node type it
 *  does not draw yet, so new nodes degrade to readable text instead of vanishing. */
export function nodeText(n: UiNode): string {
  return cardText({ schema: UI_SCHEMA, title: "", summary: "", body: [n], done: true }).text.split("\n").slice(1).join("\n");
}
const STEP_MARK: Record<UiStepStatus, string> = { pending: "○", running: "◐", done: "✓", failed: "✗", skipped: "–" };

/** Maps a numbered reply ("2", "2 yes") onto an option. Hold options need "yes"; returns "confirm" when it is missing. */
export function matchReply(reply: string, options: UiTextOption[]): UiTextOption | "confirm" | null {
  const m = /^\s*(\d{1,2})\s*(yes|y|confirm)?\s*[.!]?\s*$/i.exec(reply);
  if (!m) return null;
  const o = options.find((x) => x.n === Number(m[1]));
  if (!o) return null;
  return o.hold && !m[2] ? "confirm" : o;
}
