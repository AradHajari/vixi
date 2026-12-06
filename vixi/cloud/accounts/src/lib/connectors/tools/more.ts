import { clip } from "../http";
import { ConnectorError, type ConnectorDef, type ToolContext, type ToolDef } from "../types";
import { arr, bool, int, need, opt, s } from "./util";

// ── Linear ────────────────────────────────────────────────────────────────────────────────────────

const ISSUE_FIELDS = "id identifier title url priority dueDate updatedAt state { id name type } assignee { id name } team { id key name }";

async function gql<T>(ctx: ToolContext, query: string, variables: Record<string, unknown> = {}): Promise<T> {
  const res = await ctx.json<{ data?: T; errors?: { message: string }[] }>("https://api.linear.app/graphql", { body: { query, variables } });
  if (res.errors?.length) throw new ConnectorError("PROVIDER_ERROR", `Linear: ${res.errors.map((e) => e.message).join("; ")}`);
  return res.data as T;
}

const linearTools: ToolDef[] = [
  {
    slug: "LINEAR_LIST_TEAMS",
    name: "List teams",
    description: "List teams with their ids and keys (needed to create issues).",
    facet: "read",
    input: { type: "object", properties: {} },
    async run(ctx) {
      const d = await gql<{ teams: { nodes: unknown[] } }>(ctx, "{ teams { nodes { id key name } } }");
      return { teams: d.teams.nodes };
    },
  },
  {
    slug: "LINEAR_SEARCH_ISSUES",
    name: "Search issues",
    description: "Find issues by text, team, or those assigned to the user; open issues only unless include_done.",
    facet: "read",
    keywords: ["tickets", "bugs", "tasks", "backlog", "assigned"],
    input: {
      type: "object",
      properties: {
        query: { type: "string" },
        team_key: { type: "string", description: "e.g. ENG" },
        assigned_to_me: { type: "boolean", default: false },
        include_done: { type: "boolean", default: false },
        max_results: { type: "integer", default: 25 },
      },
    },
    async run(ctx, a) {
      const filter: Record<string, unknown> = {};
      if (s(a.query)) filter.or = [{ title: { containsIgnoreCase: s(a.query) } }, { description: { containsIgnoreCase: s(a.query) } }];
      if (s(a.team_key)) filter.team = { key: { eq: s(a.team_key) } };
      if (bool(a.assigned_to_me)) filter.assignee = { isMe: { eq: true } };
      if (!bool(a.include_done)) filter.state = { type: { nin: ["completed", "canceled"] } };
      const d = await gql<{ issues: { nodes: unknown[] } }>(
        ctx,
        `query($filter: IssueFilter, $first: Int) { issues(filter: $filter, first: $first, orderBy: updatedAt) { nodes { ${ISSUE_FIELDS} } } }`,
        { filter, first: int(a.max_results, 25, 1, 100) },
      );
      return { issues: d.issues.nodes };
    },
  },
  {
    slug: "LINEAR_GET_ISSUE",
    name: "Read issue",
    description: "Read an issue by id or identifier (ENG-123) with its description and comments.",
    facet: "read",
    input: { type: "object", properties: { issue_id: { type: "string" } }, required: ["issue_id"] },
    async run(ctx, a) {
      const d = await gql<{ issue: Record<string, unknown> & { description?: string } }>(
        ctx,
        `query($id: String!) { issue(id: $id) { ${ISSUE_FIELDS} description comments(first: 30) { nodes { body createdAt user { name } } } } }`,
        { id: s(a.issue_id) },
      );
      return { ...d.issue, description: clip(d.issue.description ?? "", 20_000) };
    },
  },
  {
    slug: "LINEAR_CREATE_ISSUE",
    name: "Create issue",
    description: "Create an issue in a team (team id from LINEAR_LIST_TEAMS). Priority: 0 none, 1 urgent, 2 high, 3 medium, 4 low.",
    facet: "write",
    keywords: ["ticket", "bug", "task", "new"],
    input: {
      type: "object",
      properties: {
        team_id: { type: "string" },
        title: { type: "string" },
        description: { type: "string", description: "Markdown." },
        priority: { type: "integer" },
        assignee_id: { type: "string" },
        state_id: { type: "string" },
      },
      required: ["team_id", "title"],
    },
    async run(ctx, a) {
      const d = await gql<{ issueCreate: { issue: unknown } }>(
        ctx,
        `mutation($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { ${ISSUE_FIELDS} } } }`,
        {
          input: {
            teamId: s(a.team_id),
            title: s(a.title),
            ...opt("description", s(a.description)),
            ...(a.priority !== undefined ? { priority: int(a.priority, 0, 0, 4) } : {}),
            ...opt("assigneeId", s(a.assignee_id)),
            ...opt("stateId", s(a.state_id)),
          },
        },
      );
      return d.issueCreate.issue;
    },
  },
  {
    slug: "LINEAR_UPDATE_ISSUE",
    name: "Update issue",
    description: "Change an issue's title, description, state, priority or assignee.",
    facet: "write",
    keywords: ["move", "close", "assign", "status"],
    input: {
      type: "object",
      properties: {
        issue_id: { type: "string" },
        title: { type: "string" },
        description: { type: "string" },
        state_id: { type: "string", description: "From LINEAR_LIST_STATES." },
        priority: { type: "integer" },
        assignee_id: { type: "string" },
      },
      required: ["issue_id"],
    },
    async run(ctx, a) {
      const d = await gql<{ issueUpdate: { issue: unknown } }>(
        ctx,
        `mutation($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success issue { ${ISSUE_FIELDS} } } }`,
        {
          id: s(a.issue_id),
          input: {
            ...opt("title", s(a.title)),
            ...opt("description", s(a.description)),
            ...opt("stateId", s(a.state_id)),
            ...(a.priority !== undefined ? { priority: int(a.priority, 0, 0, 4) } : {}),
            ...opt("assigneeId", s(a.assignee_id)),
          },
        },
      );
      return d.issueUpdate.issue;
    },
  },
  {
    slug: "LINEAR_LIST_STATES",
    name: "List workflow states",
    description: "A team's workflow states (Todo, In Progress, Done...) with ids.",
    facet: "read",
    input: { type: "object", properties: { team_id: { type: "string" } }, required: ["team_id"] },
    async run(ctx, a) {
      const d = await gql<{ workflowStates: { nodes: unknown[] } }>(
        ctx,
        "query($team: ID) { workflowStates(filter: { team: { id: { eq: $team } } }) { nodes { id name type position } } }",
        { team: s(a.team_id) },
      );
      return { states: d.workflowStates.nodes };
    },
  },
  {
    slug: "LINEAR_COMMENT_ON_ISSUE",
    name: "Comment on issue",
    description: "Add a comment to an issue.",
    facet: "write",
    input: { type: "object", properties: { issue_id: { type: "string" }, body: { type: "string" } }, required: ["issue_id", "body"] },
    async run(ctx, a) {
      const d = await gql<{ commentCreate: { comment: unknown } }>(
        ctx,
        "mutation($input: CommentCreateInput!) { commentCreate(input: $input) { success comment { id url } } }",
        { input: { issueId: s(a.issue_id), body: s(a.body) } },
      );
      return d.commentCreate.comment;
    },
  },
];

// ── Dropbox ───────────────────────────────────────────────────────────────────────────────────────

const DBX = "https://api.dropboxapi.com/2";
const DBX_CONTENT = "https://content.dropboxapi.com/2";
const MAX_DOWNLOAD = 2 * 1024 * 1024;

/** Dropbox-API-Arg must be ASCII: everything else is \u-escaped. */
export function dropboxArg(value: unknown): string {
  return JSON.stringify(value).replace(/[\u007f-￿]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

const dbxPath = (v: unknown) => {
  const p = s(v) ?? "";
  return p === "" || p === "/" ? "" : p.startsWith("/") || p.startsWith("id:") ? p : `/${p}`;
};

const entry = (m: Record<string, unknown>) => ({
  type: m[".tag"],
  name: m.name,
  path: m.path_display,
  id: m.id,
  size: m.size,
  modified: m.server_modified,
});

const dropboxTools: ToolDef[] = [
  {
    slug: "DROPBOX_SEARCH_FILES",
    name: "Search files",
    description: "Find files and folders by name or content.",
    facet: "read",
    keywords: ["documents", "find"],
    input: { type: "object", properties: { query: { type: "string" }, max_results: { type: "integer", default: 20 } }, required: ["query"] },
    async run(ctx, a) {
      const res = await ctx.json<{ matches?: { metadata?: { metadata?: Record<string, unknown> } }[] }>(`${DBX}/files/search_v2`, {
        body: { query: s(a.query), options: { max_results: int(a.max_results, 20, 1, 100) } },
      });
      return { items: (res.matches ?? []).flatMap((m) => (m.metadata?.metadata ? [entry(m.metadata.metadata)] : [])) };
    },
  },
  {
    slug: "DROPBOX_LIST_FOLDER",
    name: "List folder",
    description: "List a folder (the root by default).",
    facet: "read",
    input: { type: "object", properties: { path: { type: "string", default: "" } } },
    async run(ctx, a) {
      const res = await ctx.json<{ entries?: Record<string, unknown>[]; has_more?: boolean }>(`${DBX}/files/list_folder`, {
        body: { path: dbxPath(a.path), limit: 200 },
      });
      return { items: (res.entries ?? []).map(entry), has_more: res.has_more };
    },
  },
  {
    slug: "DROPBOX_GET_FILE_CONTENT",
    name: "Read file",
    description: "Read a small text file's content by path.",
    facet: "read",
    keywords: ["open", "read"],
    input: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
    async run(ctx, a) {
      const meta = await ctx.json<Record<string, unknown>>(`${DBX}/files/get_metadata`, { body: { path: dbxPath(a.path) } });
      if (meta[".tag"] !== "file" || Number(meta.size ?? 0) > MAX_DOWNLOAD) {
        return { ...entry(meta), content: null, note: "Not a small file; only its details are shown." };
      }
      const res = await ctx.api(`${DBX_CONTENT}/files/download`, { method: "POST", headers: { "dropbox-api-arg": dropboxArg({ path: dbxPath(a.path) }) } });
      return { ...entry(meta), content: clip(await res.text()) };
    },
  },
  {
    slug: "DROPBOX_UPLOAD_FILE",
    name: "Save text file",
    description: "Create a text file at a path, or replace it with overwrite.",
    facet: "write",
    keywords: ["save", "write", "upload", "create"],
    input: {
      type: "object",
      properties: { path: { type: "string" }, content: { type: "string" }, overwrite: { type: "boolean", default: false } },
      required: ["path", "content"],
    },
    async run(ctx, a) {
      const saved = await ctx.json<Record<string, unknown>>(`${DBX_CONTENT}/files/upload`, {
        headers: {
          "content-type": "application/octet-stream",
          "dropbox-api-arg": dropboxArg({ path: dbxPath(a.path), mode: bool(a.overwrite) ? "overwrite" : "add", autorename: !bool(a.overwrite) }),
        },
        body: Buffer.from(s(a.content) ?? "", "utf8"),
      });
      return entry({ ".tag": "file", ...saved });
    },
  },
];

// ── Todoist ───────────────────────────────────────────────────────────────────────────────────────

const TODOIST = "https://api.todoist.com/api/v1";
const rows = (v: unknown): Record<string, unknown>[] =>
  Array.isArray(v) ? v : Array.isArray((v as { results?: unknown })?.results) ? ((v as { results: Record<string, unknown>[] }).results) : [];

const task = (t: Record<string, unknown>) => ({
  id: t.id,
  content: t.content,
  description: t.description || undefined,
  due: (t.due as { string?: string; date?: string } | null | undefined)?.date,
  due_text: (t.due as { string?: string } | null | undefined)?.string,
  priority: t.priority,
  project_id: t.project_id,
  labels: t.labels,
});

const todoistTools: ToolDef[] = [
  {
    slug: "TODOIST_LIST_TASKS",
    name: "List tasks",
    description: "List open tasks, by Todoist filter (today, overdue, #Project, @label, p1) or by project.",
    facet: "read",
    keywords: ["todo", "to-do", "tasks", "today", "overdue", "reminders"],
    input: { type: "object", properties: { filter: { type: "string" }, project_id: { type: "string" } } },
    async run(ctx, a) {
      const res = s(a.filter)
        ? await ctx.json<unknown>(`${TODOIST}/tasks/filter`, { query: { query: s(a.filter), limit: 200 } })
        : await ctx.json<unknown>(`${TODOIST}/tasks`, { query: { project_id: s(a.project_id), limit: 200 } });
      return { tasks: rows(res).map(task) };
    },
  },
  {
    slug: "TODOIST_CREATE_TASK",
    name: "Add task",
    description: "Add a task; due_string takes natural language (tomorrow 5pm, every monday). Priority 4 is the most urgent.",
    facet: "write",
    keywords: ["todo", "remind", "add", "new task"],
    input: {
      type: "object",
      properties: {
        content: { type: "string" },
        description: { type: "string" },
        due_string: { type: "string" },
        priority: { type: "integer" },
        project_id: { type: "string" },
        labels: { type: "array", items: { type: "string" } },
      },
      required: ["content"],
    },
    async run(ctx, a) {
      const t = await ctx.json<Record<string, unknown>>(`${TODOIST}/tasks`, {
        body: {
          content: s(a.content),
          ...opt("description", s(a.description)),
          ...opt("due_string", s(a.due_string)),
          ...(a.priority !== undefined ? { priority: int(a.priority, 1, 1, 4) } : {}),
          ...opt("project_id", s(a.project_id)),
          ...(a.labels !== undefined ? { labels: arr(a.labels) } : {}),
        },
      });
      return task(t);
    },
  },
  {
    slug: "TODOIST_COMPLETE_TASK",
    name: "Complete task",
    description: "Mark a task done.",
    facet: "write",
    keywords: ["done", "finish", "check off"],
    input: { type: "object", properties: { task_id: { type: "string" } }, required: ["task_id"] },
    async run(ctx, a) {
      await ctx.api(`${TODOIST}/tasks/${encodeURIComponent(need(a.task_id))}/close`, { method: "POST" });
      return { id: s(a.task_id), completed: true };
    },
  },
  {
    slug: "TODOIST_LIST_PROJECTS",
    name: "List projects",
    description: "List projects with their ids.",
    facet: "read",
    input: { type: "object", properties: {} },
    async run(ctx) {
      const res = await ctx.json<unknown>(`${TODOIST}/projects`, { query: { limit: 200 } });
      return { projects: rows(res).map((p) => ({ id: p.id, name: p.name, inbox: p.inbox_project ?? p.is_inbox_project })) };
    },
  },
];

// ── Spotify ───────────────────────────────────────────────────────────────────────────────────────

const SPOTIFY = "https://api.spotify.com/v1";

const track = (t: Record<string, unknown> | undefined) =>
  t && {
    name: t.name,
    uri: t.uri,
    artists: ((t.artists as { name: string }[] | undefined) ?? []).map((x) => x.name).join(", "),
    album: (t.album as { name?: string } | undefined)?.name,
  };

const spotifyTools: ToolDef[] = [
  {
    slug: "SPOTIFY_GET_PLAYBACK",
    name: "What's playing",
    description: "The track playing now, the device, and whether it is paused.",
    facet: "read",
    keywords: ["playing", "current", "now", "music", "song"],
    input: { type: "object", properties: {} },
    async run(ctx) {
      const p = await ctx.json<Record<string, unknown>>(`${SPOTIFY}/me/player`);
      if (!p.item) return { playing: false, note: "Nothing is playing on any device." };
      return { playing: p.is_playing, track: track(p.item as Record<string, unknown>), device: (p.device as { name?: string } | undefined)?.name };
    },
  },
  {
    slug: "SPOTIFY_SEARCH",
    name: "Search music",
    description: "Search tracks, albums, artists or playlists; returns uris to play.",
    facet: "read",
    keywords: ["song", "music", "artist", "album", "find"],
    input: {
      type: "object",
      properties: { query: { type: "string" }, type: { type: "string", enum: ["track", "album", "artist", "playlist"], default: "track" }, max_results: { type: "integer", default: 10 } },
      required: ["query"],
    },
    async run(ctx, a) {
      const type = s(a.type) ?? "track";
      const res = await ctx.json<Record<string, { items?: Record<string, unknown>[] }>>(`${SPOTIFY}/search`, {
        query: { q: s(a.query), type, limit: int(a.max_results, 10, 1, 50) },
      });
      const items = res[`${type}s`]?.items ?? [];
      return { results: items.filter(Boolean).map((i) => (type === "track" ? track(i) : { name: i.name, uri: i.uri })) };
    },
  },
  {
    slug: "SPOTIFY_PLAY",
    name: "Play",
    description: "Start or resume playback: track uris, or an album, artist or playlist context_uri; nothing resumes.",
    facet: "write",
    keywords: ["play", "resume", "music", "start"],
    input: {
      type: "object",
      properties: { uris: { type: "array", items: { type: "string" } }, context_uri: { type: "string" }, device_id: { type: "string" } },
    },
    async run(ctx, a) {
      await ctx.api(`${SPOTIFY}/me/player/play`, {
        method: "PUT",
        query: { device_id: s(a.device_id) },
        body: { ...(arr(a.uris).length ? { uris: arr(a.uris) } : {}), ...opt("context_uri", s(a.context_uri)) },
      });
      return { playing: true };
    },
  },
  {
    slug: "SPOTIFY_PAUSE",
    name: "Pause",
    description: "Pause playback.",
    facet: "write",
    keywords: ["stop", "pause"],
    input: { type: "object", properties: {} },
    async run(ctx) {
      await ctx.api(`${SPOTIFY}/me/player/pause`, { method: "PUT" });
      return { paused: true };
    },
  },
  {
    slug: "SPOTIFY_SKIP",
    name: "Next or previous track",
    description: "Skip to the next track, or back to the previous one.",
    facet: "write",
    keywords: ["next", "skip", "previous", "back"],
    input: { type: "object", properties: { direction: { type: "string", enum: ["next", "previous"], default: "next" } } },
    async run(ctx, a) {
      await ctx.api(`${SPOTIFY}/me/player/${s(a.direction) === "previous" ? "previous" : "next"}`, { method: "POST" });
      return { skipped: s(a.direction) ?? "next" };
    },
  },
  {
    slug: "SPOTIFY_LIST_PLAYLISTS",
    name: "List playlists",
    description: "The user's playlists with their uris.",
    facet: "read",
    keywords: ["playlists", "library"],
    input: { type: "object", properties: { max_results: { type: "integer", default: 50 } } },
    async run(ctx, a) {
      const res = await ctx.json<{ items?: Record<string, unknown>[] }>(`${SPOTIFY}/me/playlists`, { query: { limit: int(a.max_results, 50, 1, 50) } });
      return { playlists: (res.items ?? []).map((p) => ({ name: p.name, uri: p.uri, tracks: (p.tracks as { total?: number } | undefined)?.total })) };
    },
  },
];

// ── Mock (development and end-to-end tests) ───────────────────────────────────────────────────────

const mockBase = () => (process.env.CONNECTORS_MOCK_URL ?? "").replace(/\/+$/, "");

const mockTools: ToolDef[] = [
  {
    slug: "MOCKAPP_WHOAMI",
    name: "Who am I",
    description: "The mock account's profile.",
    facet: "read",
    input: { type: "object", properties: {} },
    run: (ctx) => ctx.json(`${mockBase()}/api/me`),
  },
  {
    slug: "MOCKAPP_LIST_NOTES",
    name: "List notes",
    description: "List the mock account's notes.",
    facet: "read",
    keywords: ["notes"],
    input: { type: "object", properties: {} },
    run: (ctx) => ctx.json(`${mockBase()}/api/notes`),
  },
  {
    slug: "MOCKAPP_CREATE_NOTE",
    name: "Create note",
    description: "Add a note to the mock account.",
    facet: "write",
    keywords: ["notes", "add"],
    input: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
    run: (ctx, a) => ctx.json(`${mockBase()}/api/notes`, { body: { text: s(a.text) } }),
  },
];

export const MORE_CONNECTORS: ConnectorDef[] = [
  {
    slug: "linear",
    name: "Linear",
    description: "Find, create and update issues.",
    category: "developer",
    provider: "linear",
    scopes: ["read", "write"],
    keywords: ["issues", "tickets", "project management", "bugs", "sprint"],
    tools: linearTools,
  },
  {
    slug: "dropbox",
    name: "Dropbox",
    description: "Find, read and save files in Dropbox.",
    category: "files",
    provider: "dropbox",
    scopes: ["files.metadata.read", "files.content.read", "files.content.write"],
    keywords: ["files", "documents", "storage"],
    tools: dropboxTools,
  },
  {
    slug: "todoist",
    name: "Todoist",
    description: "See, add and complete tasks.",
    category: "productivity",
    provider: "todoist",
    scopes: ["data:read_write"],
    keywords: ["tasks", "todo", "reminders", "to-do"],
    tools: todoistTools,
  },
  {
    slug: "spotify",
    name: "Spotify",
    description: "See what is playing, search music and control playback.",
    category: "entertainment",
    provider: "spotify",
    scopes: ["user-read-playback-state", "user-modify-playback-state", "user-read-currently-playing", "playlist-read-private"],
    keywords: ["music", "songs", "playlists", "player"],
    tools: spotifyTools,
  },
  {
    slug: "mockapp",
    name: "Mock App",
    description: "The development OAuth provider (only on a deployment with CONNECTORS_MOCK_URL).",
    category: "developer",
    provider: "mock",
    scopes: ["notes"],
    keywords: ["mock", "test", "notes"],
    tools: mockTools,
  },
];
