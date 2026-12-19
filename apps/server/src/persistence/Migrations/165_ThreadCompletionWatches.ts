import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS thread_completion_watches (
      watch_id TEXT PRIMARY KEY,
      caller_thread_id TEXT NOT NULL,
      caller_provider_instance_id TEXT,
      target_environment_id TEXT,
      target_project_id TEXT,
      target_thread_id TEXT NOT NULL,
      target_run_id TEXT NOT NULL,
      target_link TEXT,
      source TEXT NOT NULL,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_thread_completion_watches_caller
      ON thread_completion_watches (caller_thread_id)
  `;
});
