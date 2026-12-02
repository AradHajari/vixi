// Calendar, Todos and Automations tables (docs/TIME.md §2, migration drizzle/0069_time.sql, hand-written).
// Lane A owns the calendar services (services/calendar), lane B the todos/automations services on these tables.
// Additive only: control runs migrate() at boot next to older user images.
import { sql } from "drizzle-orm";
import { bigserial, boolean, date, index, integer, jsonb, pgTable, primaryKey, smallint, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import type { Attendee, AutomationAction, CalendarSettings, TodoSuggestionDto, Trigger } from "@hermes/protocol";
import { users } from "./schema";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
const createdAt = () => ts("created_at").notNull().defaultNow();
const updatedAt = () => ts("updated_at").notNull().defaultNow();
const owner = () => uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" });

// ── Calendar ──────────────────────────────────────────────────────────────────

/** One per provider account (a Google/Microsoft connection, a CalDAV login) plus the always-present Vixi account. */
export const calAccounts = pgTable("cal_accounts", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: owner(),
  provider: text("provider", { enum: ["vixi", "google", "microsoft", "caldav", "device", "calendly"] }).notNull(),
  /** Connection catalog id (`google`, `microsoft`, `caldav`); null for vixi/device. */
  connectionId: text("connection_id"),
  /** Dedupe key within (user, provider): '' for vixi/google/microsoft, the server URL + username for CalDAV. */
  key: text("key").notNull().default(""),
  label: text("account_label").notNull().default(""),
  status: text("status", { enum: ["ok", "needs_auth", "needs_write", "error", "syncing"] }).notNull().default("ok"),
  error: text("error"),
  /** CalDAV: { serverUrl, vaultItemId }; Graph: { subscriptionId }. Never secrets. */
  config: jsonb("config").$type<Record<string, unknown>>().notNull().default({}),
  lastSyncAt: ts("last_sync_at"),
  lastFullSyncAt: ts("last_full_sync_at"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex("cal_accounts_user_provider_key_uq").on(t.userId, t.provider, t.key)]);

export const calCalendars = pgTable("cal_calendars", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: owner(),
  accountId: uuid("account_id").notNull().references(() => calAccounts.id, { onDelete: "cascade" }),
  providerCalendarId: text("provider_calendar_id").notNull(),
  name: text("name").notNull(),
  color: text("color").notNull().default("#4f7cff"),
  tz: text("tz"),
  access: text("access", { enum: ["owner", "writer", "reader", "freebusy"] }).notNull().default("owner"),
  kind: text("kind", { enum: ["regular", "holidays", "birthdays", "vixi_ai", "tasks"] }).notNull().default("regular"),
  isPrimary: boolean("is_primary").notNull().default(false),
  visible: boolean("visible").notNull().default(true),
  /** At most one per user (partial unique index in SQL). */
  isDefault: boolean("is_default_for_new").notNull().default(false),
  /** Google nextSyncToken / CalDAV sync-token or ctag. */
  syncToken: text("sync_token"),
  /** Graph calendarView/delta deltaLink. */
  deltaLink: text("delta_link"),
  syncWindowEnd: ts("sync_window_end"),
  lastSyncAt: ts("last_sync_at"),
  syncError: text("sync_error"),
  deletedAt: ts("deleted_at"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex("cal_calendars_account_pid_uq").on(t.accountId, t.providerCalendarId), index("cal_calendars_user_idx").on(t.userId)]);

export const calEvents = pgTable("cal_events", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: owner(),
  calendarId: uuid("calendar_id").notNull().references(() => calCalendars.id, { onDelete: "cascade" }),
  providerEventId: text("provider_event_id"),
  icalUid: text("ical_uid"),
  etag: text("etag"),
  htmlLink: text("html_link"),
  title: text("title").notNull().default(""),
  notes: text("notes"),
  location: text("location"),
  conferenceUrl: text("conference_url"),
  startAt: ts("start_at").notNull(),
  endAt: ts("end_at").notNull(),
  allDay: boolean("all_day").notNull().default(false),
  startDate: date("start_date"),
  endDate: date("end_date"),
  tz: text("tz"),
  /** RFC 5545 lines (RRULE/EXDATE/RDATE), masters only. */
  rrule: text("rrule").array(),
  /** Exceptions: the master's Vixi id (resolved after sync from seriesProviderId). */
  recurringEventId: uuid("recurring_event_id"),
  /** Provider id of the series master (Google recurringEventId, Graph seriesMasterId). */
  seriesProviderId: text("series_provider_id"),
  originalStart: ts("original_start"),
  status: text("status", { enum: ["confirmed", "tentative", "cancelled"] }).notNull().default("confirmed"),
  attendees: jsonb("attendees").$type<Attendee[]>().notNull().default([]),
  organizer: jsonb("organizer").$type<Attendee | null>(),
  myResponse: text("my_response"),
  reminders: jsonb("reminders").$type<number[] | null>(),
  visibility: text("visibility"),
  /** "opaque" (busy) | "transparent" (free). */
  transparency: text("transparency"),
  color: text("color"),
  source: text("source", { enum: ["provider", "user", "agent", "automation"] }).notNull().default("provider"),
  createdBySession: text("created_by_session"),
  todoId: uuid("todo_id"),
  syncState: text("sync_state", { enum: ["synced", "pending", "error"] }).notNull().default("synced"),
  syncError: text("sync_error"),
  providerUpdatedAt: ts("provider_updated_at"),
  /** Last provider payload (field-level merge on 412, CalDAV ical). */
  raw: jsonb("raw").$type<Record<string, unknown>>(),
  deletedAt: ts("deleted_at"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  uniqueIndex("cal_events_cal_pid_uq").on(t.calendarId, t.providerEventId),
  index("cal_events_user_start_idx").on(t.userId, t.startAt),
  index("cal_events_recurring_idx").on(t.recurringEventId),
  index("cal_events_series_idx").on(t.calendarId, t.seriesProviderId),
]);

/** Push channels: Google events.watch per calendar, Graph subscription per account (calendarId null). */
export const calChannels = pgTable("cal_channels", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: owner(),
  accountId: uuid("account_id").notNull().references(() => calAccounts.id, { onDelete: "cascade" }),
  calendarId: uuid("calendar_id").references(() => calCalendars.id, { onDelete: "cascade" }),
  provider: text("provider").notNull(),
  channelId: text("channel_id").notNull(),
  resourceId: text("resource_id"),
  tokenHash: text("token_hash").notNull(),
  expiresAt: ts("expires_at").notNull(),
  renewedAt: ts("renewed_at"),
  createdAt: createdAt(),
}, (t) => [uniqueIndex("cal_channels_channel_uq").on(t.channelId), index("cal_channels_expires_idx").on(t.expiresAt)]);

/** Provider writes that failed transiently; retried by the outbox job. */
export const calOutbox = pgTable("cal_outbox", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: owner(),
  eventId: uuid("event_id").notNull(),
  op: text("op", { enum: ["create", "update", "delete", "move", "rsvp"] }).notNull(),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
  attempts: integer("attempts").notNull().default(0),
  nextAttemptAt: ts("next_attempt_at").notNull().defaultNow(),
  lastError: text("last_error"),
  createdAt: createdAt(),
}, (t) => [index("cal_outbox_due_idx").on(t.nextAttemptAt), index("cal_outbox_event_idx").on(t.eventId)]);

/** Undo log + "Changes by Vixi" (30 days). before/after are DTO snapshots; `op` tells undo what to invert. */
export const changes = pgTable("changes", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: owner(),
  entity: text("entity", { enum: ["event", "todo", "automation"] }).notNull(),
  entityId: text("entity_id").notNull(),
  op: text("op").notNull().default("update"),
  actor: text("actor", { enum: ["user", "agent", "automation", "provider"] }).notNull(),
  sessionId: text("session_id"),
  summary: text("summary").notNull().default(""),
  before: jsonb("before").$type<Record<string, unknown> | null>(),
  after: jsonb("after").$type<Record<string, unknown> | null>(),
  undoneAt: ts("undone_at"),
  seq: bigserial("seq", { mode: "number" }).notNull(),
  createdAt: createdAt(),
}, (t) => [index("changes_user_idx").on(t.userId, t.createdAt), index("changes_entity_idx").on(t.entity, t.entityId)]);

/** Per-user calendar/todo preferences (CalendarSettings in protocol/time.ts). Kept out of `settings` (strict zod there). */
export const timeSettings = pgTable("time_settings", {
  userId: uuid("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
  data: jsonb("data").$type<Partial<CalendarSettings>>().notNull().default({}),
  updatedAt: updatedAt(),
});

// ── Todos (lane B services) ───────────────────────────────────────────────────

export const todoLists = pgTable("todo_lists", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: owner(),
  name: text("name").notNull(),
  color: text("color"),
  provider: text("provider", { enum: ["vixi", "todoist", "google_tasks", "ms_todo", "caldav"] }).notNull().default("vixi"),
  connectionId: text("connection_id"),
  providerListId: text("provider_list_id"),
  syncCursor: text("sync_cursor"),
  syncState: text("sync_state", { enum: ["synced", "pending", "error"] }).notNull().default("synced"),
  isDefault: boolean("is_default").notNull().default(false),
  visible: boolean("visible").notNull().default(true),
  sortKey: text("sort_key"),
  deletedAt: ts("deleted_at"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index("todo_lists_user_idx").on(t.userId), uniqueIndex("todo_lists_provider_uq").on(t.userId, t.provider, t.providerListId)]);

export const todos = pgTable("todos", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: owner(),
  listId: uuid("list_id").notNull().references(() => todoLists.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  notes: text("notes"),
  dueDate: date("due_date"),
  dueAt: ts("due_at"),
  plannedFor: date("planned_for"),
  scheduledEventId: uuid("scheduled_event_id"),
  priority: smallint("priority").notNull().default(0),
  doneAt: ts("done_at"),
  sortKey: text("sort_key").notNull().default("a0"),
  parentId: uuid("parent_id"),
  recurrence: text("recurrence"),
  assignee: text("assignee", { enum: ["me", "vixi"] }).notNull().default("me"),
  automationId: uuid("automation_id"),
  sessionId: text("session_id"),
  runStatus: text("run_status"),
  /** The personal agent that owns it (0099); null = the main Vixi (assignee vixi) or the person. No FK: user_agents is declared below. */
  agentId: uuid("agent_id"),
  /** One line from the run that worked on it (0099). */
  runSummary: text("run_summary"),
  sourceSessionId: text("source_session_id"),
  memberId: text("member_id"),
  carriedOver: boolean("carried_over").notNull().default(false),
  providerTaskId: text("provider_task_id"),
  etag: text("etag"),
  syncState: text("sync_state", { enum: ["synced", "pending", "error"] }).notNull().default("synced"),
  createdBy: text("created_by", { enum: ["user", "agent"] }).notNull().default("user"),
  deletedAt: ts("deleted_at"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  index("todos_user_idx").on(t.userId, t.doneAt),
  index("todos_list_idx").on(t.listId, t.sortKey),
  index("todos_planned_idx").on(t.userId, t.plannedFor),
  uniqueIndex("todos_list_provider_uq").on(t.listId, t.providerTaskId),
  index("todos_ai_open_idx").on(t.userId).where(sql`${t.assignee} = 'vixi' and ${t.doneAt} is null and ${t.deletedAt} is null`),
]);

/** Changes to the list the AI proposes on its own (0099, docs/AGENTS.md §2). Open until the person accepts or dismisses. */
export const todoSuggestions = pgTable("todo_suggestions", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: owner(),
  kind: text("kind", { enum: ["add", "update", "complete", "delete"] }).notNull(),
  todoId: uuid("todo_id"),
  title: text("title").notNull().default(""),
  fields: jsonb("fields").$type<TodoSuggestionDto["fields"]>().notNull().default({}),
  reason: text("reason").notNull().default(""),
  agentId: uuid("agent_id"),
  sessionId: text("session_id"),
  status: text("status", { enum: ["open", "accepted", "dismissed"] }).notNull().default("open"),
  decidedAt: ts("decided_at"),
  createdAt: createdAt(),
}, (t) => [index("todo_suggestions_user_idx").on(t.userId, t.status, t.createdAt)]);

// ── Personal agents (0099, docs/AGENTS.md; services/user-agents) ──────────────

export const userAgents = pgTable("user_agents", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: owner(),
  name: text("name").notNull(),
  emoji: text("emoji").notNull().default("🤖"),
  color: text("color"),
  role: text("role").notNull().default(""),
  instructions: text("instructions").notNull().default(""),
  state: text("state", { enum: ["active", "paused"] }).notNull().default("active"),
  mode: text("mode", { enum: ["manual", "smart", "auto"] }).notNull().default("smart"),
  checkinMin: integer("checkin_min"),
  dailyRuns: integer("daily_runs").notNull().default(24),
  dailyBudgetCents: integer("daily_budget_cents"),
  node: text("node"),
  deliver: text("deliver", { enum: ["app", "telegram", "whatsapp", "email"] }).notNull().default("app"),
  memory: text("memory").notNull().default(""),
  memoryUpdatedAt: ts("memory_updated_at"),
  memoryBy: text("memory_by", { enum: ["user", "agent"] }),
  /** Local day (YYYY-MM-DD) the "daily limit reached" push last went out: one per day. */
  capNotifiedOn: date("cap_notified_on"),
  createdBy: text("created_by", { enum: ["user", "agent"] }).notNull().default("user"),
  sourceSessionId: text("source_session_id"),
  deletedAt: ts("deleted_at"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index("user_agents_user_idx").on(t.userId)]);

// ── Automations (lane B services) ─────────────────────────────────────────────

export const automations = pgTable("automations", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: owner(),
  name: text("name").notNull(),
  icon: text("icon"),
  kind: text("kind", { enum: ["reminder", "agent", "run_spec"] }).notNull(),
  trigger: jsonb("trigger").$type<Trigger>().notNull(),
  action: jsonb("action").$type<AutomationAction>().notNull(),
  state: text("state", { enum: ["active", "paused", "done", "error"] }).notNull().default("active"),
  tz: text("tz"),
  showOnCalendar: boolean("show_on_calendar").notNull().default(false),
  color: text("calendar_color"),
  nextRunAt: ts("next_run_at"),
  lastRunAt: ts("last_run_at"),
  lastStatus: text("last_status"),
  lastSummary: text("last_summary"),
  runCount: integer("run_count").notNull().default(0),
  maxRuns: integer("max_runs"),
  endsAt: ts("ends_at"),
  cooldownMin: integer("cooldown_min").notNull().default(0),
  dailyCap: integer("daily_cap"),
  quiet: boolean("quiet").notNull().default(true),
  /** Missed-run policy (0070): true = one catch-up run when control is back, false = skip past the grace window. */
  catchUp: boolean("catch_up").notNull().default(true),
  createdBy: text("created_by", { enum: ["user", "agent"] }).notNull().default("user"),
  sourceSessionId: text("source_session_id"),
  memberId: text("member_id"),
  legacyJobId: text("legacy_job_id"),
  secretHash: text("secret_hash"),
  error: text("error"),
  /** The personal agent this routine (or carrier) belongs to (0099). */
  agentId: uuid("agent_id"),
  /**
   * A carrier row no list shows (0099): `agent` = one per agent (its check-ins, task and message runs), `tasks` = one per
   * person (todos handed to the main Vixi). Never counted against the plan's automation limit.
   */
  system: text("system", { enum: ["agent", "tasks"] }),
  /** Paused because its agent was paused (0099): resuming the agent resumes it. */
  heldByAgent: boolean("held_by_agent").notNull().default(false),
  deletedAt: ts("deleted_at"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index("automations_user_idx").on(t.userId, t.state), index("automations_next_idx").on(t.nextRunAt), uniqueIndex("automations_legacy_uq").on(t.userId, t.legacyJobId), index("automations_agent_idx").on(t.agentId),
  // One carrier per agent and one tasks carrier per person (docs/AGENTS.md §0).
  uniqueIndex("automations_agent_carrier_uq").on(t.agentId).where(sql`${t.system} = 'agent' and ${t.deletedAt} is null`),
  uniqueIndex("automations_tasks_carrier_uq").on(t.userId).where(sql`${t.system} = 'tasks' and ${t.deletedAt} is null`)]);

export const automationRuns = pgTable("automation_runs", {
  id: uuid("id").primaryKey().defaultRandom(),
  automationId: uuid("automation_id").notNull().references(() => automations.id, { onDelete: "cascade" }),
  userId: owner(),
  scheduledFor: ts("scheduled_for"),
  firedAt: ts("fired_at"),
  reason: jsonb("reason").$type<Record<string, unknown> | null>(),
  dedupeKey: text("dedupe_key").notNull(),
  sessionId: text("session_id"),
  swarmRunId: text("swarm_run_id"),
  memberId: text("member_id"),
  status: text("status", { enum: ["queued", "waking", "running", "ok", "silent", "needs_input", "failed", "missed", "skipped", "cancelled"] }).notNull().default("queued"),
  attempts: integer("attempts").notNull().default(0),
  /** When a run that could not start is retried next (0073); the sweep only re-kicks it after this. */
  nextAttemptAt: ts("next_attempt_at"),
  /** Agent turns re-sent after a failed turn (0073, at most MAX_TURN_RETRIES). */
  turnAttempts: integer("turn_attempts").notNull().default(0),
  summary: text("summary"),
  error: text("error"),
  costCents: integer("cost_cents"),
  finishedAt: ts("finished_at"),
  createdAt: createdAt(),
}, (t) => [
  uniqueIndex("automation_runs_dedupe_uq").on(t.dedupeKey),
  index("automation_runs_auto_idx").on(t.automationId, t.createdAt),
  index("automation_runs_user_idx").on(t.userId, t.status),
  index("automation_runs_live_created_idx").on(t.createdAt).where(sql`${t.status} in ('queued', 'waking', 'running')`),
]);

export const conditionState = pgTable("condition_state", {
  automationId: uuid("automation_id").notNull().references(() => automations.id, { onDelete: "cascade" }),
  /** '' for the automation's main condition; lets one automation keep several cursors (e.g. per mailbox). */
  key: text("key").notNull().default(""),
  cursor: text("cursor"),
  lastCheckedAt: ts("last_checked_at"),
  nextCheckAt: ts("next_check_at"),
  lastValueHash: text("last_value_hash"),
  failures: integer("failures").notNull().default(0),
  data: jsonb("data").$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
  updatedAt: updatedAt(),
}, (t) => [primaryKey({ columns: [t.automationId, t.key] }), index("condition_state_next_idx").on(t.nextCheckAt)]);
