import * as Schema from "effect/Schema";

export const MemoryScope = Schema.Literals(["user", "org", "project", "thread"]);
export type MemoryScope = typeof MemoryScope.Type;

export const MemoryRecord = Schema.Struct({
  id: Schema.String,
  scope: MemoryScope,
  scopeKey: Schema.String,
  content: Schema.String,
  writtenByAgent: Schema.String,
  threadId: Schema.optional(Schema.String),
  turnId: Schema.optional(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type MemoryRecord = typeof MemoryRecord.Type;
