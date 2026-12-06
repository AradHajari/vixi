// File change history (docs/CODING.md "File change history"): the sidecar's /hermes-cloud/sessions/:id/changes routes.
// A turn whose message reads like coding ("code", "refactor", "dark mode", "component") leaves a record with a
// few fake files when it completes; the last 5 per chat are kept. Undo answers `conflict` when a later applied record
// touched the same file, `busy` while a run is going, and `changed_since` (until force) when the message said "by hand".
import type http from "node:http";

type Json = (res: http.ServerResponse, status: number, body?: unknown) => void;
type Err = (res: http.ServerResponse, status: number, code: string, message: string, details?: Record<string, unknown>) => void;
type Body = (req: http.IncomingMessage) => Promise<Record<string, unknown>>;

interface MockFile { path: string; status: "added" | "modified" | "deleted"; added: number; removed: number; binary: boolean; diff: string }
interface MockRecord { id: string; userText: string; startedAt: number; endedAt: number; state: "applied" | "undone"; files: MockFile[]; forced: boolean }

export const CHANGES_TRIGGER = /\b(code|coding|refactor|dark mode|component)\b/i;
const KEEP = 5;

function fakeFiles(text: string, n: number): MockFile[] {
  const slug = (text.toLowerCase().match(/[a-z]+/g) ?? ["change"]).slice(0, 2).join("-") || "change";
  const add = (path: string, lines: string[]): MockFile => ({ path, status: "added", added: lines.length, removed: 0, binary: false,
    diff: `--- /dev/null\n+++ b/${path}\n@@ -0,0 +1,${lines.length} @@\n${lines.map((l) => `+${l}`).join("\n")}\n` });
  const files: MockFile[] = [
    { path: "todo-app/src/App.tsx", status: "modified", added: 3, removed: 1, binary: false,
      diff: "--- a/todo-app/src/App.tsx\n+++ b/todo-app/src/App.tsx\n@@ -1,6 +1,8 @@\n import { useState } from \"react\";\n+import { Toggle } from \"./Toggle\";\n \n export default function App() {\n-  const [items] = useState<string[]>([]);\n+  const [items] = useState<string[]>([]);\n+  const [dark, setDark] = useState(false);\n   return (\n     <main>\n" },
    add(`todo-app/src/${slug}.ts`, [`// ${text.slice(0, 60)}`, "export const enabled = true;", "export function run() {", "  return enabled;", "}"]),
    { path: "todo-app/public/logo.png", status: "added", added: 0, removed: 0, binary: true, diff: "" },
    { path: "todo-app/src/old.css", status: "deleted", added: 0, removed: 2, binary: false, diff: "--- a/todo-app/src/old.css\n+++ /dev/null\n@@ -1,2 +0,0 @@\n-body { color: #333; }\n-.old { display: none; }\n" },
  ];
  return files.slice(0, Math.max(1, Math.min(files.length, n)));
}

export function createChangesMock({ json, err, body, busy }: { json: Json; err: Err; body: Body; busy: (userId: string, sid: string) => boolean }) {
  const store = new Map<string, MockRecord[]>();
  const listOf = (userId: string, sid: string) => store.get(`${userId}:${sid}`) ?? [];
  const view = (r: MockRecord, userId: string, sid: string) => ({
    id: r.id, userText: r.userText, startedAt: r.startedAt, endedAt: r.endedAt, state: r.state, undoable: !busy(userId, sid), truncated: false,
    files: r.files.map(({ diff: _d, ...f }) => f),
  });

  /** A coding-looking turn completed: keep a record of the files it "changed". */
  function record(userId: string, sid: string, userText: string, startedAt: number) {
    if (!CHANGES_TRIGGER.test(userText)) return;
    const list = listOf(userId, sid);
    const n = list.length;
    list.push({ id: `c_${Math.floor(Date.now() / 1000)}_${Math.random().toString(16).slice(2, 6)}`, userText: userText.slice(0, 4000), startedAt, endedAt: Date.now(), state: "applied", files: fakeFiles(userText, 2 + (n % 3)), forced: false });
    store.set(`${userId}:${sid}`, list.slice(-KEEP));
  }

  async function handle(req: http.IncomingMessage, res: http.ServerResponse, inner: string, url: URL, userId: string): Promise<boolean> {
    const mm = inner.match(/^\/hermes-cloud\/sessions\/([^/]+)\/changes(?:\/([^/]+)\/(diff|undo|redo))?$/);
    if (!mm) return false;
    const sid = decodeURIComponent(mm[1]!);
    const list = listOf(userId, sid);
    const m = req.method ?? "GET";
    if (!mm[2]) {
      if (m !== "GET") return err(res, 405, "method_not_allowed", "GET only."), true;
      json(res, 200, { changes: list.map((r) => view(r, userId, sid)) });
      return true;
    }
    const rec = list.find((r) => r.id === decodeURIComponent(mm[2]!));
    if (!rec) return err(res, 404, "not_found", "That change is no longer kept."), true;
    if (mm[3] === "diff" && m === "GET") {
      const f = rec.files.find((x) => x.path === url.searchParams.get("path"));
      if (!f) return err(res, 404, "not_found", "No such file in this change."), true;
      json(res, 200, { path: f.path, status: f.status, diff: f.diff, truncated: false, ...(f.binary ? { binary: true } : {}) });
      return true;
    }
    if (m !== "POST") return err(res, 405, "method_not_allowed", "POST only."), true;
    if (busy(userId, sid)) return err(res, 409, "busy", "Vixi is working in this chat."), true;
    const b = await body(req);
    const undo = mm[3] === "undo";
    if (rec.state === (undo ? "undone" : "applied")) return json(res, 200, { ok: true, [undo ? "undone" : "redone"]: [], files: [] }), true;
    const paths = new Set(rec.files.map((f) => f.path));
    const later = undo ? list.filter((r) => r.startedAt > rec.startedAt && r.state === "applied" && r.files.some((f) => paths.has(f.path))) : [];
    if (later.length && b.cascade !== true) {
      json(res, 409, { error: { code: "conflict", message: "Later changes edited the same files.", later: later.map((r) => r.id), files: [...paths] } });
      return true;
    }
    if (/\bby hand\b/i.test(rec.userText) && !rec.forced && b.force !== true) {
      json(res, 409, { error: { code: "changed_since", message: "These files changed since.", files: [...paths] } });
      return true;
    }
    if (b.force === true) rec.forced = true;
    const touched = [...later, rec];
    for (const r of touched) r.state = undo ? "undone" : "applied";
    json(res, 200, { ok: true, [undo ? "undone" : "redone"]: touched.map((r) => r.id), files: [...new Set(touched.flatMap((r) => r.files.map((f) => f.path)))] });
    return true;
  }

  return { record, handle };
}
