/**
 * A tiny typed translator over nested JSON dictionaries. Universal (server + client).
 *
 * Message syntax (a subset of ICU MessageFormat, see docs/brand/I18N.md):
 *   "Hello {name}"                                       placeholder
 *   "{count, plural, =0 {No items} one {# item} other {# items}}"   plural (Intl.PluralRules; # = the formatted number)
 *   "{kind, select, send {Send} pay {Pay} other {Do it}}" select
 *   "{price, number}"                                    locale number
 *   "Read the <link>privacy policy</link>"               rich-text tags, rendered with t.rich(key, { link: (c) => … })
 * Apostrophes are plain text (no ICU quoting). Literal braces are not supported in messages.
 */
import { createElement, Fragment, type ReactNode } from "react";
import type { Locale } from "./config";

export type MessageValue = string | MessageTree | readonly MessageValue[];
export interface MessageTree { readonly [key: string]: MessageValue }
export type Messages = MessageTree;

export type Vars = Record<string, string | number>;
export type RichTag = (chunks: ReactNode) => ReactNode;
export type RichVars = Record<string, string | number | RichTag | ReactNode>;

export interface Translator {
  /** The formatted string at `key` (relative to the namespace). Missing keys log an error and return the key. */
  (key: string, vars?: Vars): string;
  /** Same, with `<tag>…</tag>` and `<tag/>` rendered by the functions/nodes in `vars`. */
  rich(key: string, vars?: RichVars): ReactNode;
  /** The raw value (string, object or array) at `key`, for lists and structured copy. Strings in it are NOT formatted. */
  raw<T = unknown>(key: string): T;
  /** Formats an arbitrary message string (e.g. one item of a raw() list) with this translator's locale. */
  format(message: string, vars?: Vars): string;
  has(key: string): boolean;
  /** A translator scoped to `namespace` under this one. */
  sub(namespace: string): Translator;
  readonly locale: Locale;
  readonly namespace: string;
}

/** Walks a dotted path ("nav.items.0.label"); arrays are indexed by number. */
export function lookup(messages: MessageValue, path: string): MessageValue | undefined {
  if (!path) return messages;
  let cur: MessageValue | undefined = messages;
  for (const part of path.split(".")) {
    if (cur == null || typeof cur === "string") return undefined;
    cur = (cur as Record<string, MessageValue>)[part];
  }
  return cur;
}

/* ---------- ICU subset ---------- */

type Node =
  | { k: "text"; v: string }
  | { k: "arg"; name: string; fmt?: "number" }
  | { k: "plural"; name: string; offset: number; cases: Record<string, Node[]> }
  | { k: "select"; name: string; cases: Record<string, Node[]> }
  | { k: "hash" };

const cache = new Map<string, Node[]>();

function parse(msg: string): Node[] {
  let hit = cache.get(msg);
  if (!hit) {
    hit = parseNodes(msg, { i: 0 }, false, true);
    cache.set(msg, hit);
  }
  return hit;
}

function parseNodes(s: string, pos: { i: number }, inPlural: boolean, top = false): Node[] {
  const out: Node[] = [];
  let text = "";
  const flush = () => { if (text) { out.push({ k: "text", v: text }); text = ""; } };
  while (pos.i < s.length) {
    const c = s[pos.i];
    if (c === "}" && !top) break;
    if (c === "#" && inPlural) { flush(); out.push({ k: "hash" }); pos.i++; continue; }
    if (c === "{") { flush(); pos.i++; out.push(parseArg(s, pos)); continue; }
    text += c;
    pos.i++;
  }
  flush();
  return out;
}

function readUntil(s: string, pos: { i: number }, stop: RegExp): string {
  let r = "";
  while (pos.i < s.length && !stop.test(s[pos.i])) r += s[pos.i++];
  return r.trim();
}

function parseArg(s: string, pos: { i: number }): Node {
  const name = readUntil(s, pos, /[,}]/);
  if (s[pos.i] === "}") { pos.i++; return { k: "arg", name }; }
  pos.i++; // ,
  const type = readUntil(s, pos, /[,}]/);
  if (s[pos.i] === "}") { pos.i++; return type === "number" ? { k: "arg", name, fmt: "number" } : { k: "arg", name }; }
  pos.i++; // ,
  const cases: Record<string, Node[]> = {};
  let offset = 0;
  for (;;) {
    while (pos.i < s.length && /\s/.test(s[pos.i])) pos.i++;
    if (pos.i >= s.length) break;
    if (s[pos.i] === "}") { pos.i++; break; }
    const sel = readUntil(s, pos, /[\s{]/);
    if (sel.startsWith("offset:")) { offset = Number(sel.slice(7)) || 0; continue; }
    while (pos.i < s.length && s[pos.i] !== "{") pos.i++;
    pos.i++; // {
    cases[sel] = parseNodes(s, pos, type === "plural");
    pos.i++; // }
  }
  return type === "plural" ? { k: "plural", name, offset, cases } : { k: "select", name, cases };
}

const pluralRules = new Map<string, Intl.PluralRules>();
const numberFormats = new Map<string, Intl.NumberFormat>();
const plural = (l: string) => { let p = pluralRules.get(l); if (!p) { p = new Intl.PluralRules(l); pluralRules.set(l, p); } return p; };
const num = (l: string) => { let f = numberFormats.get(l); if (!f) { f = new Intl.NumberFormat(l); numberFormats.set(l, f); } return f; };

function render(nodes: Node[], vars: Vars, locale: string, n?: number): string {
  let out = "";
  for (const node of nodes) {
    switch (node.k) {
      case "text": out += node.v; break;
      case "hash": out += n == null ? "#" : num(locale).format(n); break;
      case "arg": {
        const v = vars[node.name];
        out += v == null ? `{${node.name}}` : node.fmt === "number" && typeof v === "number" ? num(locale).format(v) : String(v);
        break;
      }
      case "plural": {
        const value = Number(vars[node.name] ?? 0);
        const x = value - node.offset;
        const branch = node.cases[`=${value}`] ?? node.cases[plural(locale).select(x)] ?? node.cases.other ?? [];
        out += render(branch, vars, locale, x);
        break;
      }
      case "select": {
        const v = String(vars[node.name] ?? "other");
        out += render(node.cases[v] ?? node.cases.other ?? [], vars, locale, n);
        break;
      }
    }
  }
  return out;
}

export function formatMessage(message: string, vars: Vars = {}, locale: string = "en"): string {
  if (!message.includes("{")) return message;
  return render(parse(message), vars, locale);
}

/* ---------- rich text ---------- */

const TAG = /<([a-zA-Z][\w-]*)\s*\/>|<([a-zA-Z][\w-]*)>|<\/([a-zA-Z][\w-]*)>/g;

/** Renders `<tag>chunks</tag>` / `<tag/>` with the given functions or nodes. Unknown tags are kept as text. */
export function renderRich(text: string, tags: RichVars): ReactNode {
  const stack: Array<{ name: string; children: ReactNode[] }> = [{ name: "", children: [] }];
  let last = 0;
  let key = 0;
  const push = (n: ReactNode) => stack[stack.length - 1].children.push(n);
  const apply = (name: string, children: ReactNode[]): ReactNode => {
    const tag = tags[name];
    const chunks = createElement(Fragment, null, ...children);
    const node = typeof tag === "function" ? (tag as RichTag)(chunks) : tag ?? chunks;
    return createElement(Fragment, { key: `r${key++}` }, node);
  };
  for (const m of text.matchAll(TAG)) {
    const at = m.index ?? 0;
    if (at > last) push(text.slice(last, at));
    last = at + m[0].length;
    const [, selfName, open, close] = m;
    if (selfName) { push(selfName in tags ? apply(selfName, []) : m[0]); continue; }
    if (open) { if (open in tags) stack.push({ name: open, children: [] }); else push(m[0]); continue; }
    if (close) {
      const top = stack[stack.length - 1];
      if (stack.length > 1 && top.name === close) { stack.pop(); push(apply(close, top.children)); }
      else push(m[0]);
    }
  }
  if (last < text.length) push(text.slice(last));
  while (stack.length > 1) { const top = stack.pop()!; push(`<${top.name}>`); top.children.forEach(push); }
  const root = stack[0].children;
  return root.length === 1 ? root[0] : createElement(Fragment, null, ...root);
}

/* ---------- translator ---------- */

export interface TranslatorOptions {
  /** called for keys missing from the dictionary (default: console.error) */
  onMissing?: (key: string, locale: Locale) => void;
}

const defaultMissing = (key: string, locale: Locale) => console.error(`[i18n] missing message "${key}" (${locale})`);

export function createTranslator(locale: Locale, messages: Messages, namespace = "", opts: TranslatorOptions = {}): Translator {
  const onMissing = opts.onMissing ?? defaultMissing;
  const full = (key: string) => (namespace ? (key ? `${namespace}.${key}` : namespace) : key);
  const get = (key: string): MessageValue | undefined => lookup(messages, full(key));
  const str = (key: string): string | null => {
    const v = get(key);
    if (typeof v === "string") return v;
    onMissing(full(key), locale);
    return null;
  };
  const t = ((key: string, vars?: Vars) => {
    const s = str(key);
    return s == null ? full(key) : formatMessage(s, vars, locale);
  }) as Translator;
  t.rich = (key, vars = {}) => {
    const s = str(key);
    if (s == null) return full(key);
    const plain: Vars = {};
    for (const [k, v] of Object.entries(vars)) if (typeof v === "string" || typeof v === "number") plain[k] = v;
    return renderRich(formatMessage(s, plain, locale), vars);
  };
  t.raw = <T,>(key: string) => {
    const v = get(key);
    if (v === undefined) onMissing(full(key), locale);
    return v as T;
  };
  t.format = (message, vars) => formatMessage(message, vars, locale);
  t.has = (key) => get(key) !== undefined;
  t.sub = (ns) => createTranslator(locale, messages, full(ns), opts);
  Object.defineProperty(t, "locale", { value: locale });
  Object.defineProperty(t, "namespace", { value: namespace });
  return t;
}

/** Deep merge used to back a partial translation with English: arrays and strings from `over` win as a whole. */
export function withFallback(base: Messages, over: Messages): Messages {
  const out: Record<string, MessageValue> = { ...base };
  for (const [k, v] of Object.entries(over)) {
    const b = base[k];
    out[k] = v && typeof v === "object" && !Array.isArray(v) && b && typeof b === "object" && !Array.isArray(b)
      ? withFallback(b as Messages, v as Messages)
      : v;
  }
  return out;
}

/** Every `{name}` / `{name, …}` argument and `<tag>` in a message (the i18n check compares these across locales). */
export function messageTokens(message: string): string[] {
  const out = new Set<string>();
  const walk = (nodes: Node[]) => {
    for (const n of nodes) {
      if (n.k === "arg") out.add(`{${n.name}}`);
      else if (n.k === "plural" || n.k === "select") { out.add(`{${n.name}}`); Object.values(n.cases).forEach(walk); }
    }
  };
  walk(parse(message));
  for (const m of message.matchAll(TAG)) out.add(`<${m[1] ?? m[2] ?? m[3]}>`);
  return [...out].sort();
}
