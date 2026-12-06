import type { GlyphName } from "./glyphs";

/**
 * What Vixi connects to, taken from the agent itself (repo root):
 * plugins/platforms/* (chat apps), skills/* and optional-skills/* (apps and tools), plugins/{browser,web,image_gen,
 * memory,computer_use} and MCP. Names, lines and "how to connect" notes live in messages/en/pages.json under
 * pages.integrations.items.<id>. "soon" marks what Vixi can't do yet.
 */
export type IntegrationStatus = "live" | "soon";
export type IntegrationCategory = "chat" | "work" | "apple" | "coding" | "computer" | "everyday" | "mcp";

export const CATEGORIES: IntegrationCategory[] = ["chat", "work", "apple", "coding", "computer", "everyday", "mcp"];

export const INTEGRATIONS: Array<{ id: string; cat: IntegrationCategory; icon: GlyphName; status: IntegrationStatus }> = [
  // plugins/platforms
  { id: "telegram", cat: "chat", icon: "send", status: "live" },
  { id: "whatsapp", cat: "chat", icon: "whatsapp", status: "live" },
  { id: "slack", cat: "chat", icon: "hash", status: "live" },
  { id: "discord", cat: "chat", icon: "chat", status: "live" },
  { id: "signal", cat: "chat", icon: "lock", status: "live" },
  { id: "teams", cat: "chat", icon: "users", status: "live" },
  { id: "googleChat", cat: "chat", icon: "chat", status: "live" },
  { id: "imessage", cat: "chat", icon: "phone", status: "live" },
  { id: "sms", cat: "chat", icon: "phone", status: "live" },
  { id: "email", cat: "chat", icon: "mail", status: "live" },
  { id: "matrix", cat: "chat", icon: "braces", status: "live" },
  { id: "mattermost", cat: "chat", icon: "hash", status: "live" },
  { id: "line", cat: "chat", icon: "chat", status: "live" },
  { id: "irc", cat: "chat", icon: "terminal", status: "live" },
  { id: "simplex", cat: "chat", icon: "shield", status: "live" },
  { id: "ntfy", cat: "chat", icon: "bell", status: "live" },
  // skills/productivity, skills/email, optional-skills/email
  { id: "gmail", cat: "work", icon: "mail", status: "live" },
  { id: "gcal", cat: "work", icon: "calendar", status: "live" },
  { id: "gdrive", cat: "work", icon: "folder", status: "live" },
  { id: "gdocs", cat: "work", icon: "file", status: "live" },
  { id: "office", cat: "work", icon: "note", status: "live" },
  { id: "himalaya", cat: "work", icon: "mail", status: "live" },
  { id: "pdf", cat: "work", icon: "file", status: "live" },
  { id: "obsidian", cat: "work", icon: "pencil", status: "live" },
  // skills/apple
  { id: "appleNotes", cat: "apple", icon: "note", status: "live" },
  { id: "reminders", cat: "apple", icon: "check", status: "live" },
  { id: "findmy", cat: "apple", icon: "map", status: "live" },
  { id: "imsgMac", cat: "apple", icon: "apple", status: "live" },
  // skills/software-development, skills/autonomous-ai-agents
  { id: "github", cat: "coding", icon: "github", status: "live" },
  { id: "claudeCode", cat: "coding", icon: "code", status: "live" },
  { id: "codex", cat: "coding", icon: "terminal", status: "live" },
  { id: "opencode", cat: "coding", icon: "braces", status: "live" },
  // plugins/{computer_use,browser,web,image_gen,memory}
  { id: "computer", cat: "computer", icon: "desktop", status: "live" },
  { id: "browser", cat: "computer", icon: "globe", status: "live" },
  { id: "web", cat: "computer", icon: "search", status: "live" },
  { id: "images", cat: "computer", icon: "image", status: "live" },
  { id: "memory", cat: "computer", icon: "brain", status: "live" },
  { id: "files", cat: "computer", icon: "folder", status: "live" },
  // everyday skills
  { id: "maps", cat: "everyday", icon: "map", status: "live" },
  { id: "prices", cat: "everyday", icon: "tag", status: "live" },
  { id: "youtube", cat: "everyday", icon: "play", status: "live" },
  { id: "hue", cat: "everyday", icon: "bulb", status: "live" },
  { id: "payments", cat: "everyday", icon: "card", status: "soon" },
  { id: "checkout", cat: "everyday", icon: "bag", status: "soon" },
  { id: "booking", cat: "everyday", icon: "plane", status: "soon" },
  // MCP
  { id: "mcp", cat: "mcp", icon: "plug", status: "live" },
  { id: "notion", cat: "mcp", icon: "note", status: "live" },
  { id: "linear", cat: "mcp", icon: "layers", status: "live" },
  { id: "a2a", cat: "mcp", icon: "link", status: "live" },
];
