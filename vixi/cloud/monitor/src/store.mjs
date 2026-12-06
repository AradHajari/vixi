// History in SQLite (node:sqlite, built into Node): every check result, each check's alert state and
// the incidents (from the alert threshold to recovery). Results older than the retention are pruned.
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const SCHEMA = `
CREATE TABLE IF NOT EXISTS results (
  check_id TEXT NOT NULL, at INTEGER NOT NULL, status TEXT NOT NULL, latency_ms INTEGER, detail TEXT
);
CREATE INDEX IF NOT EXISTS results_check_at ON results (check_id, at);
CREATE TABLE IF NOT EXISTS state (
  check_id TEXT PRIMARY KEY, name TEXT NOT NULL, grp TEXT NOT NULL, status TEXT NOT NULL,
  fails INTEGER NOT NULL DEFAULT 0, alerted TEXT, alerted_at INTEGER, since INTEGER NOT NULL,
  detail TEXT, latency_ms INTEGER, checked_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS incidents (
  id INTEGER PRIMARY KEY AUTOINCREMENT, check_id TEXT NOT NULL, name TEXT NOT NULL, status TEXT NOT NULL,
  started_at INTEGER NOT NULL, ended_at INTEGER, detail TEXT
);
CREATE INDEX IF NOT EXISTS incidents_started ON incidents (started_at);
`

export class Store {
  constructor(path) {
    if (path !== ':memory:') mkdirSync(path, { recursive: true })
    this.db = new DatabaseSync(path === ':memory:' ? path : join(path, 'monitor.sqlite'))
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;')
    this.db.exec(SCHEMA)
  }

  getState(checkId) {
    return this.db.prepare('SELECT * FROM state WHERE check_id = ?').get(checkId) ?? null
  }

  allStates() {
    return this.db.prepare('SELECT * FROM state ORDER BY grp DESC, check_id').all()
  }

  /** Forget checks no longer configured, so the feed lists only what is checked now. */
  retainChecks(ids) {
    const keep = new Set(ids)
    for (const { check_id } of this.db.prepare('SELECT check_id FROM state').all()) {
      if (!keep.has(check_id)) this.db.prepare('DELETE FROM state WHERE check_id = ?').run(check_id)
    }
  }

  record(result, state) {
    this.db.prepare('INSERT INTO results (check_id, at, status, latency_ms, detail) VALUES (?, ?, ?, ?, ?)')
      .run(state.check_id, state.checked_at, result.status, result.latencyMs ?? null, result.detail ?? null)
    this.db.prepare(`INSERT INTO state (check_id, name, grp, status, fails, alerted, alerted_at, since, detail, latency_ms, checked_at)
      VALUES (:check_id, :name, :grp, :status, :fails, :alerted, :alerted_at, :since, :detail, :latency_ms, :checked_at)
      ON CONFLICT (check_id) DO UPDATE SET name = excluded.name, grp = excluded.grp, status = excluded.status,
        fails = excluded.fails, alerted = excluded.alerted, alerted_at = excluded.alerted_at, since = excluded.since,
        detail = excluded.detail, latency_ms = excluded.latency_ms, checked_at = excluded.checked_at`)
      .run(state)
  }

  openIncident(checkId, name, status, at, detail) {
    const open = this.db.prepare('SELECT id FROM incidents WHERE check_id = ? AND ended_at IS NULL').get(checkId)
    if (open) {
      this.db.prepare('UPDATE incidents SET status = ?, detail = ? WHERE id = ?').run(status, detail, open.id)
    } else {
      this.db.prepare('INSERT INTO incidents (check_id, name, status, started_at, detail) VALUES (?, ?, ?, ?, ?)')
        .run(checkId, name, status, at, detail)
    }
  }

  closeIncident(checkId, at) {
    this.db.prepare('UPDATE incidents SET ended_at = ? WHERE check_id = ? AND ended_at IS NULL').run(at, checkId)
  }

  incidents(limit = 20) {
    return this.db.prepare('SELECT * FROM incidents ORDER BY started_at DESC LIMIT ?').all(limit)
  }

  /** Share of results that were not down since `fromMs`, or null without results. */
  uptime(checkId, fromMs) {
    const row = this.db.prepare(`SELECT COUNT(*) AS n, SUM(CASE WHEN status = 'down' THEN 0 ELSE 1 END) AS ok
      FROM results WHERE check_id = ? AND at >= ?`).get(checkId, fromMs)
    return row.n ? Math.round((row.ok / row.n) * 100000) / 1000 : null
  }

  prune(retentionMs, nowMs = Date.now()) {
    const cutoff = nowMs - retentionMs
    this.db.prepare('DELETE FROM results WHERE at < ?').run(cutoff)
    this.db.prepare('DELETE FROM incidents WHERE ended_at IS NOT NULL AND ended_at < ?').run(cutoff)
  }

  close() {
    this.db.close()
  }
}
