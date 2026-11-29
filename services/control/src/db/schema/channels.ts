// Slack/Teams/Discord chat installs, push tokens, and meeting bots/preferences.
import { sql } from "drizzle-orm";
import {
  boolean, index, integer, jsonb, pgTable, primaryKey, text, uniqueIndex, uuid,
} from "drizzle-orm/pg-core";
import { createdAt, ts } from "./common";
import { devices, users } from "./core";
import { orgConnections, orgs, spaces } from "./orgs";

// ------------------------------------------------------------------ Vixi AI for Work: Slack app (0016, CONTRACT §7)

/** One "Vixi AI for Work" Slack workspace install per org; the bot token is in the org connection's vault item. */
export const slackInstalls = pgTable("slack_installs", {
  teamId: text("team_id").primaryKey(),
  orgId: uuid("org_id").notNull().references(() => orgs.id, { onDelete: "cascade" }),
  connectionId: uuid("connection_id").notNull().references(() => orgConnections.id, { onDelete: "cascade" }),
  teamName: text("team_name"),
  enterpriseId: text("enterprise_id"),
  appId: text("app_id"),
  botUserId: text("bot_user_id").notNull(),
  status: text("status", { enum: ["active", "disabled"] }).notNull().default("active"),
  installedBy: uuid("installed_by").references(() => users.id, { onDelete: "set null" }),
  disabledReason: text("disabled_reason"),
  disabledAt: ts("disabled_at"),
  createdAt: createdAt(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("slack_installs_org_active_uq").on(t.orgId).where(sql`${t.status} = 'active'`)]);

/** Slack user → org person, matched by verified email (users:read.email). user_id null = no match (re-checked daily). */
export const slackUsers = pgTable("slack_users", {
  teamId: text("team_id").notNull(),
  slackUserId: text("slack_user_id").notNull(),
  orgId: uuid("org_id").notNull().references(() => orgs.id, { onDelete: "cascade" }),
  userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
  email: text("email"),
  isBot: boolean("is_bot").notNull().default(false),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.teamId, t.slackUserId] }), index("slack_users_user_idx").on(t.userId)]);

/** Push tokens the mobile app registers per device (0018). Expo, raw APNs or FCM tokens (0058), browser web push subscriptions (0060). */
export const pushTokens = pgTable("push_tokens", {
  deviceId: uuid("device_id").primaryKey().references(() => devices.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  provider: text("provider", { enum: ["expo", "apns", "fcm", "webpush"] }).notNull().default("expo"),
  token: text("token").notNull(),
  createdAt: createdAt(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
  lastError: text("last_error"),
  /** The device schedules calendar event reminders itself (0070): the server's event_reminder push skips it. */
  localEventReminders: boolean("local_event_reminders").notNull().default(false),
}, (t) => [index("push_tokens_user_idx").on(t.userId), uniqueIndex("push_tokens_token_uq").on(t.token)]);

/** Microsoft Teams (tenant) and Google Chat (verified Workspace domain) installs of the Vixi AI for Work app (0019). */
export const chatInstalls = pgTable("chat_installs", {
  platform: text("platform", { enum: ["teams", "gchat"] }).notNull(),
  /** Teams: the Microsoft 365 tenant id; Google Chat: a verified org domain. */
  externalId: text("external_id").notNull(),
  orgId: uuid("org_id").notNull().references(() => orgs.id, { onDelete: "cascade" }),
  connectionId: uuid("connection_id").notNull().references(() => orgConnections.id, { onDelete: "cascade" }),
  name: text("name"),
  /** Teams: the Bot Connector service URL last seen for the tenant (proactive messages). */
  serviceUrl: text("service_url"),
  /** Google Chat: the Workspace customer (domainId) seen in events. */
  customerId: text("customer_id"),
  status: text("status", { enum: ["active", "disabled"] }).notNull().default("active"),
  installedBy: uuid("installed_by").references(() => users.id, { onDelete: "set null" }),
  disabledReason: text("disabled_reason"),
  disabledAt: ts("disabled_at"),
  createdAt: createdAt(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.platform, t.externalId] }), index("chat_installs_org_idx").on(t.orgId, t.platform),
  uniqueIndex("chat_installs_teams_org_active_uq").on(t.orgId).where(sql`${t.status} = 'active' AND ${t.platform} = 'teams'`)]);

/** Teams (AAD object id) / Google Chat (users/<id>) user → org person. user_id null = no match; re-checked daily. */
export const chatUsers = pgTable("chat_users", {
  platform: text("platform", { enum: ["teams", "gchat"] }).notNull(),
  orgId: uuid("org_id").notNull().references(() => orgs.id, { onDelete: "cascade" }),
  chatUserId: text("chat_user_id").notNull(),
  /** Teams: the bot-scoped user id (29:…) used to open a 1:1 conversation. */
  platformUserId: text("platform_user_id"),
  userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
  email: text("email"),
  isBot: boolean("is_bot").notNull().default(false),
  /** A guest or someone from another tenant / Workspace: never maps. */
  external: boolean("external").notNull().default(false),
  /** Where to reach the person 1:1: Teams {conversationId, serviceUrl}; Google Chat {space}. */
  dmRef: jsonb("dm_ref").$type<Record<string, string> | null>(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.platform, t.orgId, t.chatUserId] }), index("chat_users_user_idx").on(t.platform, t.userId)]);

/** Meeting teammate bots (0019): one row per bot sent to a meeting (Recall.ai first). */
export const meetingBots = pgTable("meeting_bots", {
  id: uuid("id").primaryKey().defaultRandom(),
  orgId: uuid("org_id").notNull().references(() => orgs.id, { onDelete: "cascade" }),
  requestedBy: uuid("requested_by").notNull().references(() => users.id, { onDelete: "cascade" }),
  agentId: uuid("agent_id").references(() => users.id, { onDelete: "set null" }),
  provider: text("provider").notNull().default("recall"),
  providerBotId: text("provider_bot_id"),
  meetingUrl: text("meeting_url").notNull(),
  platform: text("platform").notNull().default("other"),
  title: text("title"),
  botName: text("bot_name").notNull(),
  status: text("status", { enum: ["scheduled", "joining", "in_call", "processing", "ready", "failed", "cancelled"] }).notNull().default("scheduled"),
  source: text("source", { enum: ["manual", "calendar"] }).notNull().default("manual"),
  joinAt: ts("join_at"),
  spaceId: uuid("space_id").references(() => spaces.id, { onDelete: "set null" }),
  organizerId: uuid("organizer_id").references(() => users.id, { onDelete: "set null" }),
  organizerEmail: text("organizer_email"),
  attendees: text("attendees").array().notNull().default(sql`'{}'`),
  calendarEventId: text("calendar_event_id"),
  notes: jsonb("notes").$type<Record<string, unknown> | null>(),
  error: text("error"),
  /** Set when the notes job claims the meeting; `processing` without it only means "call ended, waiting for the transcript". */
  notesStartedAt: ts("notes_started_at"),
  createdAt: createdAt(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("meeting_bots_provider_uq").on(t.provider, t.providerBotId).where(sql`${t.providerBotId} IS NOT NULL`),
  uniqueIndex("meeting_bots_calendar_uq").on(t.orgId, t.requestedBy, t.calendarEventId).where(sql`${t.calendarEventId} IS NOT NULL`),
  index("meeting_bots_org_idx").on(t.orgId, t.createdAt)]);

/** Per-person meeting teammate settings: calendar auto-join opt-in, default Space / teammate, tracker target. */
export const meetingPrefs = pgTable("meeting_prefs", {
  userId: uuid("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
  orgId: uuid("org_id").notNull().references(() => orgs.id, { onDelete: "cascade" }),
  autoJoin: boolean("auto_join").notNull().default(false),
  spaceId: uuid("space_id").references(() => spaces.id, { onDelete: "set null" }),
  agentId: uuid("agent_id").references(() => users.id, { onDelete: "set null" }),
  tracker: jsonb("tracker").$type<{ provider: "linear" | "jira" | "asana"; target: string } | null>(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});
