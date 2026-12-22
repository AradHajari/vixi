import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { openNodeSqlite } from "../core/adapters/nodeSqlite.ts";
import type { GraphSnapshot } from "../core/graph.ts";
import { MemoryStore } from "../core/store.ts";
import {
  MIRROR_MANIFEST,
  detectImportSources,
  extractRules,
  importCandidates,
  mirrorVault,
  parseImportFile,
  type ImportCandidate,
} from "./index.ts";

const tempDir = () =>
  NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "memory-import-")));

const write = (path: string, content: string) => {
  NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true });
  NodeFS.writeFileSync(path, content);
};

const makeStore = () =>
  MemoryStore.open({
    storage: openNodeSqlite(":memory:"),
    deviceId: "test",
    clock: () => 1_767_225_600_000,
  });

const CLAUDE_MD = `# Project rules

Follow these rules:

- Always use pnpm, never npm, for installing packages.
- I prefer small, focused pull requests
  that are easy to review.
- [Docs](https://example.com/docs)
- ok
- The API key is sk-ant-abcdefghijklmnopqrstuvwxyz123456

\`\`\`bash
- this is code, not a rule at all
\`\`\`

| col | col |
| --- | --- |

@docs/style.md
`;

describe("markdown rules", () => {
  it("keeps bullets and paragraphs, drops headings, code, links, tables and fragments", () => {
    expect(extractRules(CLAUDE_MD)).toEqual([
      "Always use pnpm, never npm, for installing packages.",
      "I prefer small, focused pull requests that are easy to review.",
      "The API key is sk-ant-abcdefghijklmnopqrstuvwxyz123456",
    ]);
  });

  it("splits an over-long paragraph into sentences", () => {
    const sentence = "Run the formatter before every commit so diffs stay small and readable.";
    const rules = extractRules(
      Array.from({ length: 6 }, () => sentence)
        .join(" ")
        .replaceAll(".", ". "),
    );
    expect(rules).toEqual([sentence]);
  });
});

describe("parsers", () => {
  it("expands CLAUDE.md @imports one level and scopes project files to the repo", async () => {
    const repo = tempDir();
    write(
      NodePath.join(repo, ".git", "config"),
      '[remote "origin"]\n\turl = git@github.com:Acme/Widgets.git\n',
    );
    write(NodePath.join(repo, "CLAUDE.md"), CLAUDE_MD);
    write(
      NodePath.join(repo, "docs", "style.md"),
      "- Prefer named exports over default exports.\n@nested.md\n",
    );
    write(NodePath.join(repo, "docs", "nested.md"), "- This nested import must not be followed.\n");
    const candidates = await parseImportFile("claude-md", NodePath.join(repo, "CLAUDE.md"));
    expect(candidates.map((candidate) => [candidate.statement, candidate.kind])).toEqual([
      ["Always use pnpm, never npm, for installing packages.", "rule"],
      ["I prefer small, focused pull requests that are easy to review.", "preference"],
      ["The API key is sk-ant-abcdefghijklmnopqrstuvwxyz123456", "rule"],
      ["Prefer named exports over default exports.", "preference"],
    ]);
    expect(new Set(candidates.map((candidate) => candidate.scope))).toEqual(
      new Set(["repo:github.com/acme/widgets"]),
    );
  });

  it("strips frontmatter from Cursor .mdc rules", async () => {
    const dir = tempDir();
    const path = NodePath.join(dir, ".cursor", "rules", "style.mdc");
    write(
      path,
      "---\ndescription: Style rules for everything\nglobs: '**/*.ts'\n---\n- Use two-space indentation in TypeScript.\n",
    );
    const candidates = await parseImportFile("cursor-rules", path);
    expect(candidates.map((candidate) => candidate.statement)).toEqual([
      "Use two-space indentation in TypeScript.",
    ]);
    expect(candidates[0]!.scope).toBeUndefined();
  });

  it("reads mem0 and ChatGPT memory exports", async () => {
    const dir = tempDir();
    write(
      NodePath.join(dir, "mem0.json"),
      JSON.stringify({
        results: [
          { memory: "Lives in Lisbon", created_at: "2025-01-01" },
          { text: "Likes dark roast coffee" },
          { id: "x" },
        ],
      }),
    );
    write(
      NodePath.join(dir, "chatgpt.json"),
      JSON.stringify(["Works as a backend engineer", { content: "Prefers concise answers" }, ""]),
    );
    const mem0 = await parseImportFile("mem0", NodePath.join(dir, "mem0.json"));
    expect(mem0.map((candidate) => [candidate.statement, candidate.kind])).toEqual([
      ["Lives in Lisbon", "fact"],
      ["Likes dark roast coffee", "preference"],
    ]);
    const chatgpt = await parseImportFile("chatgpt", NodePath.join(dir, "chatgpt.json"));
    expect(chatgpt.map((candidate) => candidate.statement)).toEqual([
      "Works as a backend engineer",
      "Prefers concise answers",
    ]);
    write(NodePath.join(dir, "bad.json"), JSON.stringify({ nope: true }));
    await expect(parseImportFile("mem0", NodePath.join(dir, "bad.json"))).rejects.toThrow(
      /Expected a list/,
    );
  });

  it("detects home sources, and a repo's own docs only when asked", () => {
    const home = tempDir();
    const cwd = tempDir();
    write(NodePath.join(home, ".claude", "CLAUDE.md"), "- x");
    write(NodePath.join(cwd, "AGENTS.md"), "- x");
    write(NodePath.join(cwd, ".cursorrules"), "- x");
    write(NodePath.join(cwd, ".cursor", "rules", "a.mdc"), "- x");
    write(NodePath.join(cwd, ".cursor", "rules", "notes.txt"), "- x");
    expect(detectImportSources({ home, cwd })).toEqual([
      { source: "claude-md", path: NodePath.join(home, ".claude", "CLAUDE.md") },
    ]);
    expect(detectImportSources({ home, cwd, includeRepoDocs: true })).toEqual([
      { source: "claude-md", path: NodePath.join(home, ".claude", "CLAUDE.md") },
      { source: "agents-md", path: NodePath.join(cwd, "AGENTS.md") },
      { source: "cursor-rules", path: NodePath.join(cwd, ".cursorrules") },
      { source: "cursor-rules", path: NodePath.join(cwd, ".cursor", "rules", "a.mdc") },
    ]);
    expect(detectImportSources({ home: tempDir() })).toEqual([]);
  });
});

describe("importCandidates", () => {
  const candidate = (statement: string, extra: Partial<ImportCandidate> = {}): ImportCandidate => ({
    statement,
    kind: "rule",
    source: "claude-md",
    path: "/fake/CLAUDE.md",
    ...extra,
  });
  const batch = [
    candidate("Always use pnpm, never npm, for installing packages."),
    candidate("Always use pnpm, never npm, for installing packages!"),
    candidate("The API key is sk-ant-abcdefghijklmnopqrstuvwxyz123456"),
    candidate("x".repeat(400)),
    candidate("Run the linter before pushing any branch.", {
      scope: "repo:github.com/acme/widgets",
    }),
  ];

  it("dry runs write nothing", () => {
    const store = makeStore();
    expect(importCandidates(store, batch, { dryRun: true })).toEqual({
      added: 2,
      reinforced: 1,
      skipped: 2,
    });
    expect(store.opCount()).toBe(0);
  });

  it("adds, reinforces near-duplicates and skips secrets and over-long text", () => {
    const store = makeStore();
    expect(importCandidates(store, batch)).toEqual({ added: 2, reinforced: 1, skipped: 2 });
    const items = store.list().items;
    expect(items.map((item) => [item.text, item.origin, item.scope]).sort()).toEqual([
      ["Always use pnpm, never npm, for installing packages.", "import", "personal"],
      ["Run the linter before pushing any branch.", "import", "repo:github.com/acme/widgets"],
    ]);
    expect(importCandidates(store, batch, { dryRun: true })).toEqual({
      added: 0,
      reinforced: 3,
      skipped: 2,
    });
    expect(importCandidates(store, batch)).toEqual({ added: 0, reinforced: 3, skipped: 2 });

    const vault = tempDir();
    expect(mirrorVault(store, vault).written).toBeGreaterThan(0);
    expect(NodeFS.readFileSync(NodePath.join(vault, "widgets.md"), "utf8")).toContain(
      "- Run the linter before pushing any branch.",
    );
  });
});

const SNAPSHOT: GraphSnapshot = {
  revision: 3,
  domains: [{ id: "work", name: "Work", angle: 0, colorToken: "blue" }],
  entities: [
    {
      id: "e1",
      name: "Widgets",
      etype: "repo",
      domainId: "work",
      parentId: null,
      x: null,
      y: null,
      mass: 1,
      createdAt: 0,
    },
    {
      id: "e2",
      name: "pnpm",
      etype: "tool",
      domainId: null,
      parentId: null,
      x: null,
      y: null,
      mass: 1,
      createdAt: 0,
    },
    {
      id: "e3",
      name: "a/b: c",
      etype: "topic",
      domainId: null,
      parentId: null,
      x: null,
      y: null,
      mass: 0,
      createdAt: 0,
    },
  ],
  links: [{ id: "l1", from: "e1", to: "e3", type: "REL", predicate: "uses", weight: 1 }],
  memories: [
    {
      id: "m1",
      kind: "rule",
      text: "Use pnpm in Widgets.",
      state: "active",
      scope: "personal",
      weight: 0.8,
      tier: "hot",
      pinned: false,
      validFrom: 0,
      validTo: null,
      retractedAt: null,
      compressedInto: null,
      disputed: false,
      expiresAt: null,
      reviewAt: null,
      gen: 0,
      truth: 1,
      entityIds: ["e1", "e2"],
    },
    {
      id: "m2",
      kind: "rule",
      text: "Archived thing.",
      state: "archived",
      scope: "personal",
      weight: 0.1,
      tier: "dormant",
      pinned: false,
      validFrom: 0,
      validTo: null,
      retractedAt: null,
      compressedInto: null,
      disputed: false,
      expiresAt: null,
      reviewAt: null,
      gen: 0,
      truth: 1,
      entityIds: ["e1"],
    },
  ],
};

describe("mirrorVault", () => {
  it("writes one note per entity with wikilinks and removes only its own stale notes", () => {
    const vault = tempDir();
    write(NodePath.join(vault, "pnpm.md"), "my own note");
    write(NodePath.join(vault, "Diary.md"), "private");
    let snapshot = SNAPSHOT;
    const source = { graph: () => snapshot };

    expect(mirrorVault(source, vault)).toEqual({ written: 4, removed: 0 });
    const widgets = NodeFS.readFileSync(NodePath.join(vault, "Widgets.md"), "utf8");
    expect(widgets).toContain('id: "e1"\ntype: "repo"\ndomain: "work"');
    expect(widgets).toContain("- Use pnpm in Widgets. [[pnpm (memory)|pnpm]]");
    expect(widgets).toContain("## Related\n\n- uses [[a-b- c|a/b: c]]");
    expect(widgets).not.toContain("Archived thing");
    expect(NodeFS.readFileSync(NodePath.join(vault, "pnpm.md"), "utf8")).toBe("my own note");
    expect(NodeFS.readFileSync(NodePath.join(vault, "index.md"), "utf8")).toContain(
      "## Work\n\n- [[Widgets]] (1)",
    );

    expect(mirrorVault(source, vault)).toEqual({ written: 0, removed: 0 });

    snapshot = { ...SNAPSHOT, entities: SNAPSHOT.entities.slice(0, 1), links: [] };
    expect(mirrorVault(source, vault)).toEqual({ written: 2, removed: 2 });
    expect(NodeFS.readdirSync(vault).sort()).toEqual([
      MIRROR_MANIFEST,
      "Diary.md",
      "Widgets.md",
      "index.md",
      "pnpm.md",
    ]);
  });
});
