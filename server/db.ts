// SQLite store (node:sqlite, no native build needed).
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { desktopDomain } from './desktop-domain.ts';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const DATA_DIR = process.env.AGENCY_DATA_DIR || join(ROOT, 'data');
// AGENCY_SECRETS_DIR exists for module tests, so they never touch the real secrets folder.
export const SECRETS_DIR = process.env.AGENCY_SECRETS_DIR || join(ROOT, 'secrets');
export const desktopProjects = desktopDomain(SECRETS_DIR, process.env);
if (process.env.AGENCY_REQUIRE_DATABASE === '1' && !statSync(join(DATA_DIR,'agency.db'),{throwIfNoEntry:false})?.size)
  throw new Error('Expected an existing Shahkelid database. Check AGENCY_DATA_DIR and its persistent mount.');
mkdirSync(DATA_DIR, { recursive: true });
mkdirSync(SECRETS_DIR, { recursive: true });

export const db = new DatabaseSync(join(DATA_DIR, 'agency.db'));
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 4000;');

db.exec(`
CREATE TABLE IF NOT EXISTS workspaces (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, site_url TEXT, cwd TEXT NOT NULL,
  settings TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS agent_config (
  workspace_id TEXT NOT NULL, agent_id TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
  model TEXT, effort TEXT, extra_instructions TEXT,
  PRIMARY KEY (workspace_id, agent_id)
);
CREATE TABLE IF NOT EXISTS agent_models (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL,
  PRIMARY KEY (workspace_id, agent_id, provider)
);
CREATE TABLE IF NOT EXISTS meta_access (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL, can_read INTEGER, can_write INTEGER,
  PRIMARY KEY (workspace_id, agent_id)
);
CREATE TABLE IF NOT EXISTS schedules (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, pipeline_id TEXT NOT NULL,
  every_days INTEGER NOT NULL, at_time TEXT NOT NULL DEFAULT '07:00', enabled INTEGER NOT NULL DEFAULT 0,
  params TEXT NOT NULL DEFAULT '{}', last_run_at TEXT, next_run_at TEXT
);
CREATE TABLE IF NOT EXISTS pipeline_runs (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, pipeline_id TEXT NOT NULL, trigger TEXT NOT NULL,
  status TEXT NOT NULL, params TEXT NOT NULL DEFAULT '{}', current_step INTEGER NOT NULL DEFAULT 0,
  revision_done INTEGER NOT NULL DEFAULT 0, started_at TEXT NOT NULL, finished_at TEXT, note TEXT
);
CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, agent_id TEXT NOT NULL,
  pipeline_run_id TEXT, step_index INTEGER, trigger TEXT NOT NULL, mode TEXT NOT NULL DEFAULT 'work',
  status TEXT NOT NULL, brief TEXT NOT NULL DEFAULT '{}', action_id TEXT,
  created_at TEXT NOT NULL, started_at TEXT, finished_at TEXT,
  cost_usd REAL, turns INTEGER, input_tokens INTEGER, output_tokens INTEGER,
  model TEXT, session_id TEXT, summary TEXT, error TEXT
);
CREATE INDEX IF NOT EXISTS runs_ws ON runs (workspace_id, created_at DESC);
CREATE TABLE IF NOT EXISTS run_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL, ts TEXT NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS run_events_run ON run_events (run_id, id);
CREATE TABLE IF NOT EXISTS reports (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, run_id TEXT, pipeline_run_id TEXT, agent_id TEXT NOT NULL,
  department TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'report', title TEXT NOT NULL, summary TEXT,
  markdown TEXT NOT NULL, score REAL, data TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS reports_ws ON reports (workspace_id, created_at DESC);
CREATE TABLE IF NOT EXISTS metric_daily (
  workspace_id TEXT NOT NULL, source TEXT NOT NULL, date TEXT NOT NULL, key TEXT NOT NULL, value REAL NOT NULL,
  PRIMARY KEY (workspace_id, source, date, key)
);
CREATE TABLE IF NOT EXISTS gsc_rows (
  workspace_id TEXT NOT NULL, period TEXT NOT NULL, dim TEXT NOT NULL, key TEXT NOT NULL,
  clicks REAL, impressions REAL, ctr REAL, position REAL,
  PRIMARY KEY (workspace_id, period, dim, key)
);
CREATE TABLE IF NOT EXISTS actions (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, run_id TEXT, agent_id TEXT, department TEXT NOT NULL,
  platform TEXT NOT NULL, type TEXT NOT NULL, title TEXT NOT NULL, rationale TEXT, expected_impact TEXT,
  risk TEXT NOT NULL DEFAULT 'low', payload TEXT NOT NULL DEFAULT '{}', hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'proposed', created_at TEXT NOT NULL, decided_at TEXT, decision_note TEXT,
  exec_run_id TEXT, result TEXT
);
CREATE INDEX IF NOT EXISTS actions_ws ON actions (workspace_id, status, created_at DESC);
CREATE TABLE IF NOT EXISTS content (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, slug TEXT,
  target_keyword TEXT, status TEXT NOT NULL DEFAULT 'draft', markdown TEXT NOT NULL DEFAULT '',
  meta TEXT NOT NULL DEFAULT '{}', score REAL, run_id TEXT, parent_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS campaigns (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, platform TEXT NOT NULL, name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft', config TEXT NOT NULL DEFAULT '{}', blueprint TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS assets (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, campaign_id TEXT, platform TEXT NOT NULL,
  name TEXT NOT NULL, source_url TEXT, local_path TEXT, mime TEXT, width INTEGER, height INTEGER,
  duration REAL, bytes INTEGER, ratio TEXT, placements TEXT, notes TEXT,
  status TEXT NOT NULL DEFAULT 'catalogued', platform_ref TEXT, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS keywords (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, campaign_id TEXT, source TEXT NOT NULL,
  keyword TEXT NOT NULL, match_type TEXT, intent TEXT, ad_group TEXT, landing_page TEXT,
  volume REAL, volume_source TEXT, negative INTEGER NOT NULL DEFAULT 0, note TEXT,
  status TEXT NOT NULL DEFAULT 'suggested', created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS connections (
  workspace_id TEXT NOT NULL, key TEXT NOT NULL, status TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '{}',
  checked_at TEXT NOT NULL, PRIMARY KEY (workspace_id, key)
);
CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS chat_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT, campaign_id TEXT NOT NULL, role TEXT NOT NULL, text TEXT NOT NULL, ts TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS chat_campaign ON chat_messages (campaign_id, id);
`);
// Columns added after the first release.
const hasColumn = (table: string, col: string) => (db.prepare(`PRAGMA table_info(${table})`).all() as any[]).some((c) => c.name === col);
for (const col of ['why', 'outcome']) if (!hasColumn('actions', col)) db.exec(`ALTER TABLE actions ADD COLUMN ${col} TEXT`);
// reports.brief: at most three short lines for the owner (found, change, result). Null on reports saved before it existed.
if (!hasColumn('schedules', 'weekday')) db.exec('ALTER TABLE schedules ADD COLUMN weekday INTEGER');
if (!hasColumn('campaigns', 'archived_at')) db.exec('ALTER TABLE campaigns ADD COLUMN archived_at TEXT');
if (!hasColumn('actions', 'priority')) db.exec('ALTER TABLE actions ADD COLUMN priority TEXT');
if (!hasColumn('reports', 'brief')) db.exec('ALTER TABLE reports ADD COLUMN brief TEXT');
if (!hasColumn('chat_messages', 'cost_usd')) db.exec('ALTER TABLE chat_messages ADD COLUMN cost_usd REAL');
// Trust layer. actions.expectation: what the change should do and how it is checked (JSON); review_on: the date of that check;
// applied_at: when it went live; original_payload, edited_fields, edited_at: the owner's edits before approving.
// runs.knew: which notes and lessons the agent was given (JSON). All are null on rows saved before they existed.
for (const col of ['expectation', 'review_on', 'applied_at', 'original_payload', 'edited_fields', 'edited_at']) if (!hasColumn('actions', col)) db.exec(`ALTER TABLE actions ADD COLUMN ${col} TEXT`);
if (!hasColumn('runs', 'knew')) db.exec('ALTER TABLE runs ADD COLUMN knew TEXT');
// runs.parent_run_id: the run that asked, on a consultation (trigger and mode "consult"). actions.decided_via: "phone" when the
// owner decided in Telegram; null means in the panel.
// runs.cached_tokens: the part of input_tokens the provider had already read, billed at a fraction of the price.
if (!hasColumn('runs', 'cached_tokens')) db.exec('ALTER TABLE runs ADD COLUMN cached_tokens INTEGER');
if (!hasColumn('runs', 'parent_run_id')) db.exec('ALTER TABLE runs ADD COLUMN parent_run_id TEXT');
if (!hasColumn('actions', 'decided_via')) db.exec('ALTER TABLE actions ADD COLUMN decided_via TEXT');
if (!hasColumn('schedules', 'desk_thread_id')) db.exec('ALTER TABLE schedules ADD COLUMN desk_thread_id TEXT');
for (const col of ['desk_thread_id', 'schedule_id', 'desk_reported_at']) {
  if (!hasColumn('pipeline_runs', col)) db.exec(`ALTER TABLE pipeline_runs ADD COLUMN ${col} TEXT`);
}

export const uid = (prefix: string) => `${prefix}_${randomBytes(6).toString('hex')}`;
export const now = () => new Date().toISOString();
const clean = (params: unknown[]) => params.map((p) => (p === undefined ? null : typeof p === 'boolean' ? (p ? 1 : 0) : p)) as any[];
export const all = (sql: string, ...params: unknown[]): any[] => db.prepare(sql).all(...clean(params));
export const one = (sql: string, ...params: unknown[]): any => db.prepare(sql).get(...clean(params));
export const exec = (sql: string, ...params: unknown[]) => db.prepare(sql).run(...clean(params));
export const J = <T>(s: unknown, fallback: T): T => {
  if (typeof s !== 'string' || !s) return fallback;
  try { return JSON.parse(s) as T; } catch { return fallback; }
};
export const kvGet = <T>(key: string, fallback: T): T => J(one('SELECT value FROM kv WHERE key = ?', key)?.value, fallback);
export const kvSet = (key: string, value: unknown) =>
  exec('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, JSON.stringify(value));

export function workspace(id: string) {
  const w = one('SELECT * FROM workspaces WHERE id = ?', id);
  return w ? { ...w, settings: J<Record<string, any>>(w.settings, {}) } : null;
}
