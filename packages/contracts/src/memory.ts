import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

// Servers from before Vixi Memory 2 send no strengths, so their map draws every connection alike.
const Standing = {
  strength: Schema.Number.pipe(Schema.withDecodingDefaultKey(Effect.succeed(0))),
  weight: Schema.Number.pipe(Schema.withDecodingDefaultKey(Effect.succeed(0))),
  mentions: Schema.Number.pipe(Schema.withDecodingDefaultKey(Effect.succeed(1))),
  lastMentioned: Schema.Number.pipe(Schema.withDecodingDefaultKey(Effect.succeed(0))),
};

/** The wire form of `vixi-memory`'s requests, which its map sends and its `handle` answers. */
const MemoryRecord = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  question: Schema.NullOr(Schema.String).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  about: Schema.Array(Schema.String),
  project: Schema.NullOr(Schema.String),
  source: Schema.String,
  heard: Schema.NullOr(Schema.Boolean).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  created: Schema.Number,
  pinned: Schema.Boolean,
  history: Schema.Array(Schema.Struct({ text: Schema.String, until: Schema.Number })),
  ...Standing,
});

const MemoryLink = { from: Schema.String, relation: Schema.String, to: Schema.String };

export const MemoryRequest = Schema.Union([
  Schema.Struct({ do: Schema.Literal("load"), since: Schema.optionalKey(Schema.String) }),
  Schema.Struct({ do: Schema.Literal("search"), query: Schema.String }),
  Schema.Struct({
    do: Schema.Literal("add"),
    text: Schema.String,
    about: Schema.optionalKey(Schema.Array(Schema.String)),
  }),
  Schema.Struct({
    do: Schema.Literal("edit"),
    id: Schema.String,
    text: Schema.optionalKey(Schema.String),
    about: Schema.optionalKey(Schema.Array(Schema.String)),
    pinned: Schema.optionalKey(Schema.Boolean),
    heard: Schema.optionalKey(Schema.Boolean),
    project: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
  Schema.Struct({ do: Schema.Literal("forget"), id: Schema.String }),
  Schema.Struct({ do: Schema.Literal("restore"), memory: MemoryRecord }),
  Schema.Struct({ do: Schema.Literal("link"), ...MemoryLink }),
  Schema.Struct({ do: Schema.Literal("unlink"), id: Schema.String }),
  Schema.Struct({ do: Schema.Literal("rename"), key: Schema.String, name: Schema.String }),
]);
export type MemoryRequest = typeof MemoryRequest.Type;

/** Null when nothing changed since the version a `load` named. */
export const MemoryState = Schema.NullOr(
  Schema.Struct({
    version: Schema.String,
    memories: Schema.Array(MemoryRecord),
    things: Schema.Array(Schema.Struct({ key: Schema.String, name: Schema.String })),
    links: Schema.Array(Schema.Struct({ id: Schema.String, ...MemoryLink, ...Standing })),
    reading: Schema.optionalKey(
      Schema.Struct({
        ids: Schema.Array(Schema.String),
        agent: Schema.String,
        at: Schema.Number,
      }),
    ),
    found: Schema.optionalKey(
      Schema.Array(Schema.Struct({ id: Schema.String, score: Schema.Number })),
    ),
  }),
);
export type MemoryState = typeof MemoryState.Type;

export class MemoryError extends Schema.TaggedError<MemoryError>()("MemoryError", {
  message: Schema.String,
}) {}
