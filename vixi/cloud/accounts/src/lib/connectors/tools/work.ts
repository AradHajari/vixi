import { clip } from "../http";
import { ConnectorError, ProviderAuthError, type ConnectorDef, type ToolContext, type ToolDef } from "../types";
import { arr, int, opt, s } from "./util";

// ── GitHub ────────────────────────────────────────────────────────────────────────────────────────

const GH = "https://api.github.com";
const ghHeaders = { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" };
const repoPath = (a: Record<string, unknown>) => `${GH}/repos/${encodeURIComponent(s(a.owner) ?? "")}/${encodeURIComponent(s(a.repo) ?? "")}`;
const repoProps = { owner: { type: "string", description: "User or organisation." }, repo: { type: "string" } } as const;

interface GhIssue {
  number: number;
  title: string;
  state: string;
  html_url: string;
  user?: { login: string };
  labels?: { name: string }[];
  assignees?: { login: string }[];
  comments?: number;
  created_at?: string;
  updated_at?: string;
  body?: string | null;
  pull_request?: unknown;
  repository_url?: string;
}

const issue = (i: GhIssue, withBody = false) => ({
  number: i.number,
  title: i.title,
  state: i.state,
  kind: i.pull_request ? "pull_request" : "issue",
  repository: i.repository_url?.replace(`${GH}/repos/`, ""),
  author: i.user?.login,
  labels: i.labels?.map((l) => l.name),
  assignees: i.assignees?.map((x) => x.login),
  comments: i.comments,
  updated: i.updated_at,
  url: i.html_url,
  ...(withBody ? { body: clip(i.body ?? "", 20_000) } : {}),
});

const githubTools: ToolDef[] = [
  {
    slug: "GITHUB_LIST_REPOSITORIES",
    name: "List repositories",
    description: "List repositories the account can access, most recently updated first.",
    facet: "read",
    keywords: ["repos", "projects", "code"],
    input: {
      type: "object",
      properties: {
        affiliation: { type: "string", default: "owner,collaborator,organization_member" },
        max_results: { type: "integer", default: 30, description: "1 to 100." },
      },
    },
    async run(ctx, a) {
      const repos = await ctx.json<Record<string, unknown>[]>(`${GH}/user/repos`, {
        headers: ghHeaders,
        query: { sort: "updated", per_page: int(a.max_results, 30, 1, 100), affiliation: s(a.affiliation) },
      });
      return {
        repositories: repos.map((r) => ({
          full_name: r.full_name,
          private: r.private,
          description: r.description,
          default_branch: r.default_branch,
          updated: r.updated_at,
          url: r.html_url,
        })),
      };
    },
  },
  {
    slug: "GITHUB_SEARCH_ISSUES",
    name: "Search issues and pull requests",
    description:
      "Search issues and pull requests with GitHub search syntax, e.g. `repo:owner/name is:open is:pr`, `assignee:@me is:open`, `involves:@me`.",
    facet: "read",
    keywords: ["issues", "pull requests", "prs", "bugs", "tickets", "review"],
    input: { type: "object", properties: { query: { type: "string" }, max_results: { type: "integer", default: 20 } }, required: ["query"] },
    async run(ctx, a) {
      const res = await ctx.json<{ total_count: number; items: GhIssue[] }>(`${GH}/search/issues`, {
        headers: ghHeaders,
        query: { q: s(a.query), per_page: int(a.max_results, 20, 1, 100), sort: "updated" },
      });
      return { total: res.total_count, items: res.items.map((i) => issue(i)) };
    },
  },
  {
    slug: "GITHUB_GET_ISSUE",
    name: "Read issue or pull request",
    description: "Read an issue or pull request with its description and latest comments.",
    facet: "read",
    input: { type: "object", properties: { ...repoProps, number: { type: "integer" } }, required: ["owner", "repo", "number"] },
    async run(ctx, a) {
      const base = `${repoPath(a)}/issues/${int(a.number, 0, 0, Number.MAX_SAFE_INTEGER)}`;
      const [i, comments] = await Promise.all([
        ctx.json<GhIssue>(base, { headers: ghHeaders }),
        ctx.json<{ user?: { login: string }; body?: string; created_at?: string }[]>(`${base}/comments`, {
          headers: ghHeaders,
          query: { per_page: 30 },
        }),
      ]);
      return {
        ...issue(i, true),
        latest_comments: comments.map((c) => ({ author: c.user?.login, at: c.created_at, body: clip(c.body ?? "", 4000) })),
      };
    },
  },
  {
    slug: "GITHUB_CREATE_ISSUE",
    name: "Create issue",
    description: "Open an issue in a repository.",
    facet: "write",
    keywords: ["bug", "ticket", "report", "new issue"],
    input: {
      type: "object",
      properties: {
        ...repoProps,
        title: { type: "string" },
        body: { type: "string" },
        labels: { type: "array", items: { type: "string" } },
        assignees: { type: "array", items: { type: "string" } },
      },
      required: ["owner", "repo", "title"],
    },
    async run(ctx, a) {
      const i = await ctx.json<GhIssue>(`${repoPath(a)}/issues`, {
        headers: ghHeaders,
        body: { title: s(a.title), ...opt("body", s(a.body)), labels: arr(a.labels), assignees: arr(a.assignees) },
      });
      return issue(i);
    },
  },
  {
    slug: "GITHUB_COMMENT_ON_ISSUE",
    name: "Comment on issue or pull request",
    description: "Add a comment to an issue or pull request.",
    facet: "write",
    keywords: ["reply", "comment"],
    input: { type: "object", properties: { ...repoProps, number: { type: "integer" }, body: { type: "string" } }, required: ["owner", "repo", "number", "body"] },
    async run(ctx, a) {
      const c = await ctx.json<{ id: number; html_url: string }>(`${repoPath(a)}/issues/${int(a.number, 0, 0, Number.MAX_SAFE_INTEGER)}/comments`, {
        headers: ghHeaders,
        body: { body: s(a.body) },
      });
      return { id: c.id, url: c.html_url };
    },
  },
  {
    slug: "GITHUB_UPDATE_ISSUE",
    name: "Update issue",
    description: "Change an issue's title, body, state (open or closed), labels or assignees.",
    facet: "write",
    keywords: ["close", "reopen", "edit", "label", "assign"],
    input: {
      type: "object",
      properties: {
        ...repoProps,
        number: { type: "integer" },
        title: { type: "string" },
        body: { type: "string" },
        state: { type: "string", enum: ["open", "closed"] },
        labels: { type: "array", items: { type: "string" } },
        assignees: { type: "array", items: { type: "string" } },
      },
      required: ["owner", "repo", "number"],
    },
    async run(ctx, a) {
      const i = await ctx.json<GhIssue>(`${repoPath(a)}/issues/${int(a.number, 0, 0, Number.MAX_SAFE_INTEGER)}`, {
        method: "PATCH",
        headers: ghHeaders,
        body: {
          ...opt("title", s(a.title)),
          ...opt("body", s(a.body)),
          ...opt("state", s(a.state)),
          ...(a.labels !== undefined ? { labels: arr(a.labels) } : {}),
          ...(a.assignees !== undefined ? { assignees: arr(a.assignees) } : {}),
        },
      });
      return issue(i);
    },
  },
  {
    slug: "GITHUB_LIST_PULL_REQUESTS",
    name: "List pull requests",
    description: "List a repository's pull requests.",
    facet: "read",
    keywords: ["prs", "review", "merge"],
    input: {
      type: "object",
      properties: { ...repoProps, state: { type: "string", enum: ["open", "closed", "all"], default: "open" }, max_results: { type: "integer", default: 20 } },
      required: ["owner", "repo"],
    },
    async run(ctx, a) {
      const prs = await ctx.json<Record<string, unknown>[]>(`${repoPath(a)}/pulls`, {
        headers: ghHeaders,
        query: { state: s(a.state) ?? "open", per_page: int(a.max_results, 20, 1, 100), sort: "updated", direction: "desc" },
      });
      return {
        pull_requests: prs.map((p) => ({
          number: p.number,
          title: p.title,
          state: p.state,
          draft: p.draft,
          author: (p.user as { login?: string } | undefined)?.login,
          head: (p.head as { ref?: string } | undefined)?.ref,
          base: (p.base as { ref?: string } | undefined)?.ref,
          updated: p.updated_at,
          url: p.html_url,
        })),
      };
    },
  },
  {
    slug: "GITHUB_GET_FILE_CONTENT",
    name: "Read file from repository",
    description: "Read a file (or list a directory) in a repository at a branch, tag or commit.",
    facet: "read",
    keywords: ["code", "source", "readme"],
    input: { type: "object", properties: { ...repoProps, path: { type: "string" }, ref: { type: "string" } }, required: ["owner", "repo", "path"] },
    async run(ctx, a) {
      const path = (s(a.path) ?? "").split("/").filter(Boolean).map(encodeURIComponent).join("/");
      const res = await ctx.json<Record<string, unknown> | Record<string, unknown>[]>(`${repoPath(a)}/contents/${path}`, {
        headers: ghHeaders,
        query: { ref: s(a.ref) },
      });
      if (Array.isArray(res)) return { directory: res.map((e) => ({ name: e.name, type: e.type, path: e.path, size: e.size })) };
      const content = res.encoding === "base64" && typeof res.content === "string" ? Buffer.from(res.content, "base64").toString("utf8") : null;
      return { path: res.path, size: res.size, sha: res.sha, url: res.html_url, content: content === null ? null : clip(content) };
    },
  },
];

// ── Notion ────────────────────────────────────────────────────────────────────────────────────────

const NOTION = "https://api.notion.com/v1";
const notionHeaders = { "notion-version": "2022-06-28" };

type RichText = { plain_text?: string }[];
const plain = (rt: RichText | undefined) => (rt ?? []).map((t) => t.plain_text ?? "").join("");

function title(obj: Record<string, unknown>): string {
  if (Array.isArray(obj.title)) return plain(obj.title as RichText);
  const props = (obj.properties ?? {}) as Record<string, { type?: string; title?: RichText }>;
  const t = Object.values(props).find((p) => p.type === "title");
  return plain(t?.title);
}

/** Markdown-ish text for a page's top-level blocks. */
function blockText(b: Record<string, unknown>): string {
  const type = String(b.type);
  const value = (b[type] ?? {}) as { rich_text?: RichText; checked?: boolean; title?: string };
  const text = plain(value.rich_text);
  const prefix: Record<string, string> = {
    heading_1: "# ",
    heading_2: "## ",
    heading_3: "### ",
    bulleted_list_item: "- ",
    numbered_list_item: "1. ",
    quote: "> ",
    to_do: value.checked ? "- [x] " : "- [ ] ",
  };
  if (type === "code") return `\`\`\`\n${text}\n\`\`\``;
  if (type === "child_page") return `[page] ${value.title ?? ""} (${String(b.id)})`;
  if (type === "child_database") return `[database] ${value.title ?? ""} (${String(b.id)})`;
  if (type === "divider") return "---";
  return (prefix[type] ?? "") + text;
}

/** Paragraph blocks from plain text; Notion caps one text run at 2000 characters. */
export function paragraphs(text: string): Record<string, unknown>[] {
  return text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)
    .flatMap((p) => {
      const chunks: string[] = [];
      for (let i = 0; i < p.length; i += 2000) chunks.push(p.slice(i, i + 2000));
      return chunks.map((content) => ({ object: "block", type: "paragraph", paragraph: { rich_text: [{ type: "text", text: { content } }] } }));
    })
    .slice(0, 100);
}

const notionId = (v: unknown) => encodeURIComponent((s(v) ?? "").replace(/^.*([0-9a-f]{32}).*$/i, "$1"));

const notionTools: ToolDef[] = [
  {
    slug: "NOTION_SEARCH",
    name: "Search pages and databases",
    description: "Find pages and databases shared with the connection by title.",
    facet: "read",
    keywords: ["find", "wiki", "notes", "docs"],
    input: {
      type: "object",
      properties: {
        query: { type: "string" },
        type: { type: "string", enum: ["page", "database"], description: "Only pages or only databases." },
        max_results: { type: "integer", default: 20 },
      },
    },
    async run(ctx, a) {
      const res = await ctx.json<{ results: Record<string, unknown>[] }>(`${NOTION}/search`, {
        headers: notionHeaders,
        body: {
          ...opt("query", s(a.query)),
          ...(s(a.type) ? { filter: { property: "object", value: s(a.type) } } : {}),
          page_size: int(a.max_results, 20, 1, 100),
        },
      });
      return { results: res.results.map((r) => ({ id: r.id, type: r.object, title: title(r), url: r.url, edited: r.last_edited_time })) };
    },
  },
  {
    slug: "NOTION_GET_PAGE",
    name: "Read page",
    description: "Read a page: its properties and its content as text.",
    facet: "read",
    keywords: ["open", "read", "note"],
    input: { type: "object", properties: { page_id: { type: "string", description: "Page id or URL." } }, required: ["page_id"] },
    async run(ctx, a) {
      const pid = notionId(a.page_id);
      const [page, blocks] = await Promise.all([
        ctx.json<Record<string, unknown>>(`${NOTION}/pages/${pid}`, { headers: notionHeaders }),
        ctx.json<{ results: Record<string, unknown>[]; has_more: boolean }>(`${NOTION}/blocks/${pid}/children`, {
          headers: notionHeaders,
          query: { page_size: 100 },
        }),
      ]);
      return {
        id: page.id,
        title: title(page),
        url: page.url,
        properties: page.properties,
        content: clip(blocks.results.map(blockText).join("\n")),
        truncated: blocks.has_more,
      };
    },
  },
  {
    slug: "NOTION_CREATE_PAGE",
    name: "Create page",
    description: "Create a page under a parent page (or as a row in a database) with a title and text content.",
    facet: "write",
    keywords: ["new", "write", "note", "add"],
    input: {
      type: "object",
      properties: {
        parent_page_id: { type: "string" },
        parent_database_id: { type: "string" },
        title: { type: "string" },
        content: { type: "string", description: "Plain text; blank lines separate paragraphs." },
        properties: { type: "object", description: "Database properties in Notion's format (databases only)." },
      },
      required: ["title"],
    },
    async run(ctx, a) {
      const db = s(a.parent_database_id);
      if (!db && !s(a.parent_page_id)) throw new ConnectorError("INVALID_ARGUMENTS", "Give parent_page_id or parent_database_id.");
      let titleProp = "title";
      if (db) {
        const schema = await ctx.json<{ properties: Record<string, { type: string }> }>(`${NOTION}/databases/${notionId(db)}`, { headers: notionHeaders });
        titleProp = Object.entries(schema.properties).find(([, p]) => p.type === "title")?.[0] ?? "Name";
      }
      const page = await ctx.json<Record<string, unknown>>(`${NOTION}/pages`, {
        headers: notionHeaders,
        body: {
          parent: db ? { database_id: notionId(db) } : { page_id: notionId(a.parent_page_id) },
          properties: {
            ...((a.properties && typeof a.properties === "object" ? a.properties : {}) as Record<string, unknown>),
            [titleProp]: { title: [{ type: "text", text: { content: s(a.title) ?? "" } }] },
          },
          children: paragraphs(s(a.content) ?? ""),
        },
      });
      return { id: page.id, url: page.url };
    },
  },
  {
    slug: "NOTION_APPEND_TO_PAGE",
    name: "Add to page",
    description: "Append text paragraphs to the end of a page.",
    facet: "write",
    keywords: ["append", "add", "write"],
    input: { type: "object", properties: { page_id: { type: "string" }, content: { type: "string" } }, required: ["page_id", "content"] },
    async run(ctx, a) {
      await ctx.api(`${NOTION}/blocks/${notionId(a.page_id)}/children`, {
        method: "PATCH",
        headers: notionHeaders,
        body: { children: paragraphs(s(a.content) ?? "") },
      });
      return { appended: true };
    },
  },
  {
    slug: "NOTION_QUERY_DATABASE",
    name: "Query database",
    description: "List a database's rows, optionally with a Notion filter and sorts.",
    facet: "read",
    keywords: ["table", "rows", "tasks", "list"],
    input: {
      type: "object",
      properties: {
        database_id: { type: "string" },
        filter: { type: "object", description: "A Notion database filter object." },
        sorts: { type: "array", items: { type: "object" } },
        max_results: { type: "integer", default: 50 },
      },
      required: ["database_id"],
    },
    async run(ctx, a) {
      const res = await ctx.json<{ results: Record<string, unknown>[]; has_more: boolean }>(`${NOTION}/databases/${notionId(a.database_id)}/query`, {
        headers: notionHeaders,
        body: {
          page_size: int(a.max_results, 50, 1, 100),
          ...(a.filter && typeof a.filter === "object" ? { filter: a.filter } : {}),
          ...(Array.isArray(a.sorts) ? { sorts: a.sorts } : {}),
        },
      });
      return { rows: res.results.map((r) => ({ id: r.id, title: title(r), url: r.url, properties: r.properties })), has_more: res.has_more };
    },
  },
];

// ── Slack ─────────────────────────────────────────────────────────────────────────────────────────

const SLACK = "https://slack.com/api";

/** Slack answers 200 with `ok: false`; auth failures become a reconnect, others a provider error. */
async function slack<T extends Record<string, unknown>>(ctx: ToolContext, method: string, params: Record<string, unknown>, post = false): Promise<T> {
  const clean = Object.fromEntries(Object.entries(params).filter(([, v]) => v !== undefined && v !== ""));
  const res = post
    ? await ctx.json<T>(`${SLACK}/${method}`, { body: clean, headers: { "content-type": "application/json; charset=utf-8" } })
    : await ctx.json<T>(`${SLACK}/${method}`, { query: clean as Record<string, string> });
  if (res.ok === false) {
    const error = String(res.error ?? "unknown_error");
    if (["invalid_auth", "token_revoked", "token_expired", "account_inactive", "not_authed"].includes(error)) {
      throw new ProviderAuthError(error);
    }
    throw new ConnectorError("PROVIDER_ERROR", `Slack refused ${method}: ${error}`);
  }
  return res;
}

const slackTools: ToolDef[] = [
  {
    slug: "SLACK_LIST_CHANNELS",
    name: "List channels",
    description: "List channels and conversations the user is in (public and private channels; DMs with types=im).",
    facet: "read",
    keywords: ["channels", "rooms", "conversations"],
    input: {
      type: "object",
      properties: { types: { type: "string", default: "public_channel,private_channel" }, max_results: { type: "integer", default: 100 } },
    },
    async run(ctx, a) {
      const res = await slack<{ channels: Record<string, unknown>[] }>(ctx, "users.conversations", {
        types: s(a.types) ?? "public_channel,private_channel",
        limit: int(a.max_results, 100, 1, 1000),
        exclude_archived: true,
      });
      return {
        channels: res.channels.map((c) => ({
          id: c.id,
          name: c.name,
          private: c.is_private,
          im_user: c.user,
          topic: (c.topic as { value?: string } | undefined)?.value || undefined,
        })),
      };
    },
  },
  {
    slug: "SLACK_GET_MESSAGES",
    name: "Read channel messages",
    description: "Read recent messages in a channel or DM (newest first), or the replies of one thread with thread_ts.",
    facet: "read",
    keywords: ["history", "messages", "read", "thread"],
    input: {
      type: "object",
      properties: {
        channel: { type: "string", description: "Channel id (from SLACK_LIST_CHANNELS)." },
        thread_ts: { type: "string" },
        oldest: { type: "string", description: "Only messages after this Unix timestamp." },
        max_results: { type: "integer", default: 30 },
      },
      required: ["channel"],
    },
    async run(ctx, a) {
      const params = { channel: s(a.channel), limit: int(a.max_results, 30, 1, 200), oldest: s(a.oldest) };
      const res = s(a.thread_ts)
        ? await slack<{ messages: Record<string, unknown>[] }>(ctx, "conversations.replies", { ...params, ts: s(a.thread_ts) })
        : await slack<{ messages: Record<string, unknown>[] }>(ctx, "conversations.history", params);
      return { messages: res.messages.map((m) => ({ ts: m.ts, user: m.user ?? m.bot_id, text: m.text, thread_ts: m.thread_ts, replies: m.reply_count })) };
    },
  },
  {
    slug: "SLACK_SEND_MESSAGE",
    name: "Send message",
    description: "Post a message as the user in a channel or DM, or reply in a thread with thread_ts.",
    facet: "write",
    keywords: ["post", "message", "reply", "dm", "chat"],
    input: { type: "object", properties: { channel: { type: "string" }, text: { type: "string" }, thread_ts: { type: "string" } }, required: ["channel", "text"] },
    async run(ctx, a) {
      const res = await slack<{ channel: string; ts: string }>(ctx, "chat.postMessage", { channel: s(a.channel), text: s(a.text), thread_ts: s(a.thread_ts) }, true);
      return { channel: res.channel, ts: res.ts, sent: true };
    },
  },
  {
    slug: "SLACK_SEARCH_MESSAGES",
    name: "Search messages",
    description: "Search messages across the workspace with Slack search syntax (in:#channel, from:@name, after:2026-01-01).",
    facet: "read",
    keywords: ["find", "search"],
    input: { type: "object", properties: { query: { type: "string" }, max_results: { type: "integer", default: 20 } }, required: ["query"] },
    async run(ctx, a) {
      const res = await slack<{ messages?: { total?: number; matches?: Record<string, unknown>[] } }>(ctx, "search.messages", {
        query: s(a.query),
        count: int(a.max_results, 20, 1, 100),
        sort: "timestamp",
      });
      return {
        total: res.messages?.total ?? 0,
        matches: (res.messages?.matches ?? []).map((m) => ({
          channel: (m.channel as { name?: string; id?: string } | undefined)?.name,
          channel_id: (m.channel as { id?: string } | undefined)?.id,
          user: m.username,
          ts: m.ts,
          text: m.text,
          link: m.permalink,
        })),
      };
    },
  },
  {
    slug: "SLACK_LIST_USERS",
    name: "List people",
    description: "List people in the workspace with their ids, names and titles.",
    facet: "read",
    keywords: ["people", "members", "users", "team"],
    input: { type: "object", properties: { max_results: { type: "integer", default: 200 } } },
    async run(ctx, a) {
      const res = await slack<{ members: Record<string, unknown>[] }>(ctx, "users.list", { limit: int(a.max_results, 200, 1, 1000) });
      return {
        users: res.members
          .filter((m) => !m.deleted && !m.is_bot)
          .map((m) => {
            const p = (m.profile ?? {}) as Record<string, unknown>;
            return { id: m.id, name: m.name, real_name: p.real_name, title: p.title || undefined, email: p.email };
          }),
      };
    },
  },
];

export const WORK_CONNECTORS: ConnectorDef[] = [
  {
    slug: "github",
    name: "GitHub",
    description: "Repositories, issues, pull requests and code.",
    category: "developer",
    provider: "github",
    scopes: ["repo", "user:email"],
    keywords: ["code", "repository", "git", "issues", "pull requests", "dev"],
    tools: githubTools,
  },
  {
    slug: "notion",
    name: "Notion",
    description: "Search, read and write the pages and databases you share with Vixi.",
    category: "productivity",
    provider: "notion",
    scopes: [],
    keywords: ["wiki", "notes", "docs", "knowledge", "database"],
    tools: notionTools,
  },
  {
    slug: "slack",
    name: "Slack",
    description: "Read and send messages and search your workspace, as you.",
    category: "communication",
    provider: "slack",
    scopes: [
      "channels:read",
      "channels:history",
      "groups:read",
      "groups:history",
      "im:read",
      "im:history",
      "mpim:read",
      "mpim:history",
      "chat:write",
      "users:read",
      "users:read.email",
      "search:read",
    ],
    keywords: ["chat", "messages", "team", "workspace", "dm"],
    tools: slackTools,
  },
];

