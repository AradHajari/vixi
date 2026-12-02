// Software-factory Settings -> Coding agents.
import { boolean, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { users } from "./schema";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
export const CODING_AGENTS = ["hermes", "claude-code", "codex", "opencode", "cursor", "antigravity", "gemini"] as const;
export type CodingAgent = (typeof CODING_AGENTS)[number];

export const codingAgentPrefs = pgTable("coding_agent_prefs", {
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  agent: text("agent", { enum: CODING_AGENTS }).notNull(),
  enabled: boolean("enabled").notNull().default(true),
  checkState: text("check_state", { enum: ["never", "ok", "failed"] }).notNull().default("never"),
  checkAt: ts("check_at"),
  checkMs: integer("check_ms"),
  checkMessage: text("check_message"),
  detected: jsonb("detected").$type<Record<string, unknown>>(),
  detectedAt: ts("detected_at"),
  computerName: text("computer_name"),
  meter: jsonb("meter").$type<Record<string, unknown>>(),
}, (t) => [primaryKey({ columns: [t.userId, t.agent] })]);

export const codingAgentCommands = pgTable("coding_agent_commands", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  agent: text("agent").notNull(),
  kind: text("kind", { enum: ["connect", "check"] }).notNull(),
  state: text("state", { enum: ["pending", "done"] }).notNull().default("pending"),
  result: jsonb("result").$type<Record<string, unknown>>(),
  createdAt: ts("created_at").notNull().defaultNow(),
  doneAt: ts("done_at"),
}, (t) => [index("coding_agent_commands_user_pending").on(t.userId, t.state, t.createdAt)]);
