import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as NodeSqlite from "node:sqlite";

class OldMemoryError extends Schema.TaggedError<OldMemoryError>()("OldMemoryError", {
  cause: Schema.Defect(),
}) {}

/** A note as Vixi Memory takes it in. With an agent, it waits there for the person's yes. */
const OldNote = Schema.Struct({
  text: Schema.String,
  about: Schema.fromJsonString(Schema.Array(Schema.String)),
  project: Schema.NullOr(Schema.String),
  agent: Schema.String,
  made: Schema.Number,
});
const decodeOldNotes = Schema.decodeUnknownEffect(Schema.Array(OldNote));

// `you` stood for the person in `about`, and as the source for what they wrote themselves.
// Projects had no host in their name, and Vixi Memory's have one.
const NOTES = `
  SELECT text, created AS made,
    iif(source = 'you', 'import', source) AS agent,
    iif(instr(project, '/'), 'github.com/' || project, project) AS project,
    (SELECT json_group_array(coalesce(thing.name, one.value))
       FROM json_each(memory.about) AS one LEFT JOIN thing ON thing.key = one.value
      WHERE one.value <> 'you') AS about
  FROM memory WHERE gone = 0 ORDER BY created`;

/**
 * The notes of an older Vixi Memory, which was another program. Even reading a SQLite file in place can
 * write beside it, and an agent may still be using this one, so a copy is read.
 */
export const readOldNotes = Effect.fn("readOldNotes")(function* (folder: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if (!(yield* fs.exists(path.join(folder, "memory.db")))) return [];
  const copy = yield* fs.makeTempDirectoryScoped({ prefix: "vixi-old-memory-" });
  for (const name of ["memory.db", "memory.db-wal"]) {
    const file = path.join(folder, name);
    if (yield* fs.exists(file)) yield* fs.copyFile(file, path.join(copy, name));
  }
  const rows = yield* Effect.try({
    try: () => {
      const database = new NodeSqlite.DatabaseSync(path.join(copy, "memory.db"));
      try {
        return database.prepare(NOTES).all();
      } finally {
        database.close();
      }
    },
    catch: (cause) => new OldMemoryError({ cause }),
  });
  return yield* decodeOldNotes(rows);
}, Effect.scoped);
