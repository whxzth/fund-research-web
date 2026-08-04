import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const moduleDir = path.dirname(fileURLToPath(import.meta.url));
const defaultDatabasePath = process.env.FUND_RESEARCH_DB || path.join(moduleDir, 'fund-research.sqlite');
let activePath;
let activeDatabase;

function resolvePath(filename = defaultDatabasePath) {
  return filename === ':memory:' ? filename : path.resolve(filename);
}

export function getDatabase(filename = defaultDatabasePath) {
  const resolved = resolvePath(filename);
  if (activeDatabase && activePath === resolved) return activeDatabase;
  if (activeDatabase) activeDatabase.close();
  if (resolved !== ':memory:') mkdirSync(path.dirname(resolved), { recursive: true });
  activeDatabase = new DatabaseSync(resolved);
  activePath = resolved;
  activeDatabase.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  activeDatabase.exec([
    'CREATE TABLE IF NOT EXISTS portfolio_state (',
    '  user_id TEXT PRIMARY KEY,',
    "  holdings_json TEXT NOT NULL DEFAULT '[]',",
    "  watchlist_json TEXT NOT NULL DEFAULT '[]',",
    "  settings_json TEXT NOT NULL DEFAULT '{}',",
    "  plans_json TEXT NOT NULL DEFAULT '[]',",
    "  reminders_json TEXT NOT NULL DEFAULT '[]',",
    "  transactions_json TEXT NOT NULL DEFAULT '[]',",
    '  revision INTEGER NOT NULL DEFAULT 0,',
    '  updated_at TEXT NOT NULL',
    ');',
    'CREATE TABLE IF NOT EXISTS portfolio_backups (',
    '  id INTEGER PRIMARY KEY AUTOINCREMENT,',
    '  user_id TEXT NOT NULL,',
    '  payload_json TEXT NOT NULL,',
    '  created_at TEXT NOT NULL',
    ');',
    'CREATE INDEX IF NOT EXISTS idx_portfolio_backups_user_created ON portfolio_backups(user_id, created_at);',
    'CREATE TABLE IF NOT EXISTS audit_events (',
    '  id INTEGER PRIMARY KEY AUTOINCREMENT,',
    '  user_id TEXT NOT NULL,',
    '  event_type TEXT NOT NULL,',
    '  payload_json TEXT NOT NULL,',
    '  created_at TEXT NOT NULL',
    ');',
    'CREATE INDEX IF NOT EXISTS idx_audit_events_user_created ON audit_events(user_id, created_at);',
    'CREATE TABLE IF NOT EXISTS forecast_evaluations (',
    '  id INTEGER PRIMARY KEY AUTOINCREMENT,',
    '  user_id TEXT NOT NULL,',
    '  code TEXT NOT NULL,',
    '  horizon INTEGER NOT NULL,',
    '  signal_date TEXT NOT NULL,',
    '  predicted_probability REAL NOT NULL,',
    '  predicted_return REAL,',
    '  actual_return REAL NOT NULL,',
    "  model_version TEXT NOT NULL DEFAULT 'unknown',",
    '  created_at TEXT NOT NULL',
    ');',
    'CREATE INDEX IF NOT EXISTS idx_forecast_evaluations_user_horizon ON forecast_evaluations(user_id, horizon, created_at);',
    'CREATE TABLE IF NOT EXISTS forecast_predictions (',
    '  id INTEGER PRIMARY KEY AUTOINCREMENT,',
    '  user_id TEXT NOT NULL,',
    '  code TEXT NOT NULL,',
    '  horizon INTEGER NOT NULL,',
    '  signal_date TEXT NOT NULL,',
    '  predicted_probability REAL NOT NULL,',
    '  predicted_return REAL,',
    "  model_version TEXT NOT NULL DEFAULT 'unknown',",
    "  data_version TEXT NOT NULL DEFAULT 'unknown',",
    '  created_at TEXT NOT NULL,',
    '  settled_at TEXT,',
    '  actual_return REAL,',
    '  UNIQUE(user_id, code, horizon, signal_date, model_version, data_version)',
    ');',
    'CREATE INDEX IF NOT EXISTS idx_forecast_predictions_pending ON forecast_predictions(user_id, code, horizon, actual_return);',
    "CREATE TABLE IF NOT EXISTS monitor_schedule (",
    "  user_id TEXT PRIMARY KEY,",
    "  enabled INTEGER NOT NULL DEFAULT 1,",
    "  run_time TEXT NOT NULL DEFAULT '08:30',",
    "  weekdays_only INTEGER NOT NULL DEFAULT 1,",
    "  last_run_date TEXT,",
    "  last_started_at TEXT,",
    "  last_completed_at TEXT,",
    "  last_status TEXT,",
    "  last_error TEXT,",
    "  attempt_date TEXT,",
    "  attempt_count INTEGER NOT NULL DEFAULT 0,",
    "  next_attempt_at TEXT,",
    "  lease_token TEXT,",
    "  lease_expires_at TEXT,",
    "  updated_at TEXT NOT NULL",
    ");",
    "CREATE TABLE IF NOT EXISTS daily_monitor_reports (",
    "  id INTEGER PRIMARY KEY AUTOINCREMENT,",
    "  user_id TEXT NOT NULL,",
    "  report_date TEXT NOT NULL,",
    "  status TEXT NOT NULL,",
    "  generated_at TEXT NOT NULL,",
    "  report_json TEXT NOT NULL,",
    "  created_at TEXT NOT NULL,",
    "  UNIQUE(user_id, report_date)",
    ");",
    "CREATE INDEX IF NOT EXISTS idx_daily_monitor_reports_user_date ON daily_monitor_reports(user_id, report_date);",
    'CREATE TABLE IF NOT EXISTS cache_entries (',
    '  namespace TEXT NOT NULL,',
    '  cache_key TEXT NOT NULL,',
    '  value_json TEXT NOT NULL,',
    '  expires_at INTEGER NOT NULL,',
    '  updated_at TEXT NOT NULL,',
    '  PRIMARY KEY(namespace, cache_key)',
    ');',
    'CREATE INDEX IF NOT EXISTS idx_cache_entries_expiry ON cache_entries(namespace, expires_at);',
  ].join(String.fromCharCode(10)));
  const migrations = [
    ['portfolio_state', 'revision', 'INTEGER NOT NULL DEFAULT 0'],
    ['monitor_schedule', 'attempt_date', 'TEXT'],
    ['monitor_schedule', 'attempt_count', 'INTEGER NOT NULL DEFAULT 0'],
    ['monitor_schedule', 'next_attempt_at', 'TEXT'],
    ['monitor_schedule', 'lease_token', 'TEXT'],
    ['monitor_schedule', 'lease_expires_at', 'TEXT'],
  ];
  for (const [table, column, definition] of migrations) {
    const exists = activeDatabase.prepare(`PRAGMA table_info(${table})`).all().some((item) => item.name === column);
    if (!exists) activeDatabase.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
  return activeDatabase;
}

export function closeDatabase() {
  if (activeDatabase) activeDatabase.close();
  activeDatabase = undefined;
  activePath = undefined;
}

export { defaultDatabasePath };
