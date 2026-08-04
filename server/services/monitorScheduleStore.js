import { randomUUID } from 'node:crypto';
import { getDatabase } from '../data/database.js';

const TIME_PATTERN = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const REPORT_TIME_ZONE = 'Asia/Shanghai';

export const MONITOR_MAX_DAILY_ATTEMPTS = 4;
export const MONITOR_LEASE_MS = 10 * 60_000;
export const MONITOR_RETRY_BACKOFF_MS = Object.freeze([5 * 60_000, 15 * 60_000, 45 * 60_000]);

const DEFAULT_SCHEDULE = {
  enabled: true,
  runTime: '08:30',
  weekdaysOnly: true,
  lastRunDate: null,
  lastStartedAt: null,
  lastCompletedAt: null,
  lastStatus: 'never',
  lastError: null,
  attemptDate: null,
  attemptCount: 0,
  nextAttemptAt: null,
  leaseExpiresAt: null,
};

function fail(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  throw error;
}

function databaseFor(filename) {
  return getDatabase(filename);
}

function asDate(value, field = 'date') {
  const date = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  if (Number.isNaN(date.getTime())) fail(field + ' must be a valid date');
  return date;
}

function normalizeCalendarDate(value, field = 'date') {
  const text = String(value ?? '');
  if (!DATE_PATTERN.test(text)) fail(field + ' must use YYYY-MM-DD format');
  const parsed = new Date(text + 'T00:00:00.000Z');
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== text) {
    fail(field + ' must be a valid calendar date');
  }
  return text;
}

function normalizeTimestamp(value, fallback, field = 'timestamp') {
  const selected = value === undefined || value === null || value === '' ? fallback : value;
  const date = asDate(selected, field);
  return date.toISOString();
}

function normalizeBoolean(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  if (value === true || value === false) return value;
  if (value === 1 || value === '1' || value === 'true') return true;
  if (value === 0 || value === '0' || value === 'false') return false;
  fail('schedule boolean fields must be true or false');
}

function normalizeTime(value, fallback = DEFAULT_SCHEDULE.runTime) {
  const next = value === undefined || value === null || value === '' ? fallback : String(value);
  if (!TIME_PATTERN.test(next)) fail('runTime must use HH:mm format');
  return next;
}

function normalizeAttemptLimit(value = MONITOR_MAX_DAILY_ATTEMPTS) {
  const limit = Number(value);
  if (!Number.isInteger(limit) || limit < 1 || limit > 20) fail('maxAttempts must be an integer between 1 and 20');
  return limit;
}

function normalizeLeaseMs(value = MONITOR_LEASE_MS) {
  const duration = Number(value);
  if (!Number.isFinite(duration) || duration < 1_000 || duration > 60 * 60_000) {
    fail('leaseMs must be between 1000 and 3600000 milliseconds');
  }
  return Math.round(duration);
}

function retryDelay(attemptCount, retryBackoffMs = MONITOR_RETRY_BACKOFF_MS) {
  const values = Array.from(retryBackoffMs || []).map(Number);
  if (!values.length || values.some((value) => !Number.isFinite(value) || value < 1_000 || value > 24 * 60 * 60_000)) {
    fail('retryBackoffMs must contain delays between 1000 and 86400000 milliseconds');
  }
  return values[Math.min(Math.max(0, attemptCount - 1), values.length - 1)];
}

function shanghaiParts(now = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: REPORT_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(asDate(now, 'now')).filter((part) => part.type !== 'literal').map((part) => [part.type, part.value]));
  return {
    date: parts.year + '-' + parts.month + '-' + parts.day,
    time: parts.hour + ':' + parts.minute,
    weekday: parts.weekday,
  };
}

export function todayShanghai(now = new Date()) {
  return shanghaiParts(now).date;
}

function rowToSchedule(row) {
  if (!row) return { ...DEFAULT_SCHEDULE };
  const attemptCount = Number(row.attemptCount);
  return {
    enabled: Boolean(row.enabled),
    runTime: normalizeTime(row.runTime),
    weekdaysOnly: Boolean(row.weekdaysOnly),
    lastRunDate: row.lastRunDate || null,
    lastStartedAt: row.lastStartedAt || null,
    lastCompletedAt: row.lastCompletedAt || null,
    lastStatus: row.lastStatus || 'never',
    lastError: row.lastError || null,
    attemptDate: row.attemptDate || null,
    attemptCount: Number.isInteger(attemptCount) && attemptCount > 0 ? attemptCount : 0,
    nextAttemptAt: row.nextAttemptAt || null,
    leaseExpiresAt: row.leaseExpiresAt || null,
  };
}

function readScheduleRecord(database, userId) {
  const row = database.prepare(
    'SELECT enabled, run_time AS runTime, weekdays_only AS weekdaysOnly, last_run_date AS lastRunDate, ' +
    'last_started_at AS lastStartedAt, last_completed_at AS lastCompletedAt, last_status AS lastStatus, last_error AS lastError, ' +
    'attempt_date AS attemptDate, attempt_count AS attemptCount, next_attempt_at AS nextAttemptAt, ' +
    'lease_token AS leaseToken, lease_expires_at AS leaseExpiresAt ' +
    'FROM monitor_schedule WHERE user_id = ?',
  ).get(userId);
  return row ? { ...rowToSchedule(row), leaseToken: row.leaseToken || null } : null;
}

function ensureScheduleRow(database, userId, timestamp) {
  database.prepare(
    'INSERT INTO monitor_schedule (user_id, enabled, run_time, weekdays_only, last_status, attempt_count, updated_at) ' +
    "VALUES (?, 1, '08:30', 1, 'never', 0, ?) ON CONFLICT(user_id) DO NOTHING",
  ).run(userId, timestamp);
}

function withoutLeaseToken(record) {
  if (!record) return { ...DEFAULT_SCHEDULE };
  const { leaseToken, ...schedule } = record;
  return schedule;
}

export function getMonitorSchedule({ userId = 'local', filename } = {}) {
  return withoutLeaseToken(readScheduleRecord(databaseFor(filename), userId));
}

export function saveMonitorSchedule(input = {}, { userId = 'local', filename, now = new Date() } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('schedule must be a JSON object');
  const database = databaseFor(filename);
  const timestamp = asDate(now, 'now').toISOString();
  ensureScheduleRow(database, userId, timestamp);
  const current = withoutLeaseToken(readScheduleRecord(database, userId));
  const next = {
    ...current,
    enabled: normalizeBoolean(input.enabled, current.enabled),
    runTime: normalizeTime(input.runTime, current.runTime),
    weekdaysOnly: normalizeBoolean(input.weekdaysOnly, current.weekdaysOnly),
  };
  database.prepare(
    'UPDATE monitor_schedule SET enabled = ?, run_time = ?, weekdays_only = ?, updated_at = ? WHERE user_id = ?',
  ).run(next.enabled ? 1 : 0, next.runTime, next.weekdaysOnly ? 1 : 0, timestamp, userId);
  return next;
}

export function isMonitorScheduleDue(schedule, now = new Date(), { maxAttempts = MONITOR_MAX_DAILY_ATTEMPTS } = {}) {
  if (!schedule?.enabled) return false;
  const timestamp = asDate(now, 'now');
  const parts = shanghaiParts(timestamp);
  const limit = normalizeAttemptLimit(maxAttempts);
  if (schedule.weekdaysOnly && ['Sat', 'Sun'].includes(parts.weekday)) return false;
  if (parts.time < normalizeTime(schedule.runTime)) return false;
  if (schedule.lastRunDate === parts.date && schedule.lastStatus === 'ready') return false;
  if (schedule.attemptDate === parts.date && Number(schedule.attemptCount || 0) >= limit) return false;
  if (schedule.leaseExpiresAt && Date.parse(schedule.leaseExpiresAt) > timestamp.getTime()) return false;
  if (schedule.nextAttemptAt && Date.parse(schedule.nextAttemptAt) > timestamp.getTime()) return false;
  return true;
}

export function claimMonitorRun({
  userId = 'local',
  filename,
  now = new Date(),
  leaseMs = MONITOR_LEASE_MS,
  maxAttempts = MONITOR_MAX_DAILY_ATTEMPTS,
} = {}) {
  const database = databaseFor(filename);
  const instant = asDate(now, 'now');
  const timestamp = instant.toISOString();
  const parts = shanghaiParts(instant);
  const duration = normalizeLeaseMs(leaseMs);
  const limit = normalizeAttemptLimit(maxAttempts);
  database.exec('BEGIN IMMEDIATE');
  try {
    ensureScheduleRow(database, userId, timestamp);
    let current = readScheduleRecord(database, userId);
    const leaseExpired = current.leaseToken && (!current.leaseExpiresAt || Date.parse(current.leaseExpiresAt) <= instant.getTime());
    if (current.attemptDate === parts.date && current.attemptCount >= limit && leaseExpired) {
      database.prepare(
        'UPDATE monitor_schedule SET last_run_date = ?, last_completed_at = ?, last_status = ?, last_error = ?, ' +
        'lease_token = NULL, lease_expires_at = NULL, next_attempt_at = NULL, updated_at = ? WHERE user_id = ?',
      ).run(parts.date, timestamp, 'error', 'Automatic monitor lease expired after the final daily attempt', timestamp, userId);
      current = readScheduleRecord(database, userId);
    }
    if (!isMonitorScheduleDue(current, instant, { maxAttempts: limit })) {
      database.exec('COMMIT');
      return null;
    }
    const previousAttemptCount = current.attemptDate === parts.date ? current.attemptCount : 0;
    const attemptCount = previousAttemptCount + 1;
    const leaseToken = randomUUID();
    const leaseExpiresAt = new Date(instant.getTime() + duration).toISOString();
    const lastError = leaseExpired ? 'Previous automatic monitor lease expired; retrying' : null;
    database.prepare(
      'UPDATE monitor_schedule SET attempt_date = ?, attempt_count = ?, next_attempt_at = NULL, lease_token = ?, lease_expires_at = ?, ' +
      'last_started_at = ?, last_status = ?, last_error = ?, updated_at = ? WHERE user_id = ?',
    ).run(parts.date, attemptCount, leaseToken, leaseExpiresAt, timestamp, 'running', lastError, timestamp, userId);
    const claimed = readScheduleRecord(database, userId);
    database.exec('COMMIT');
    return claimed;
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}

function normalizeDailyReport(report, now) {
  if (!report || typeof report !== 'object' || Array.isArray(report)) fail('daily report must be a JSON object');
  const instant = asDate(now, 'now');
  const reportDate = normalizeCalendarDate(report.reportDate ?? todayShanghai(instant), 'daily report date');
  const generatedAt = normalizeTimestamp(report.generatedAt, instant, 'daily report generatedAt');
  const rawStatus = String(report.status || 'unavailable').trim();
  const status = (rawStatus || 'unavailable').slice(0, 30);
  const normalized = { ...report, reportDate, generatedAt, status };
  const payload = JSON.stringify(normalized);
  if (Buffer.byteLength(payload, 'utf8') > 2_000_000) fail('daily report exceeds 2MB', 413);
  return { normalized, payload, reportDate, generatedAt, status };
}

function upsertDailyReport(database, reportData, userId, timestamp) {
  database.prepare(
    'INSERT INTO daily_monitor_reports (user_id, report_date, status, generated_at, report_json, created_at) VALUES (?, ?, ?, ?, ?, ?) ' +
    'ON CONFLICT(user_id, report_date) DO UPDATE SET status=excluded.status, generated_at=excluded.generated_at, ' +
    'report_json=excluded.report_json, created_at=excluded.created_at ' +
    'WHERE (excluded.generated_at > daily_monitor_reports.generated_at ' +
    "AND NOT (daily_monitor_reports.status = 'ready' AND excluded.status <> 'ready')) " +
    "OR (excluded.generated_at = daily_monitor_reports.generated_at AND daily_monitor_reports.status <> 'ready' AND excluded.status = 'ready')",
  ).run(userId, reportData.reportDate, reportData.status, reportData.generatedAt, reportData.payload, timestamp);
  const row = database.prepare(
    'SELECT report_json AS report FROM daily_monitor_reports WHERE user_id = ? AND report_date = ?',
  ).get(userId, reportData.reportDate);
  try {
    return JSON.parse(row.report);
  } catch {
    fail('daily report payload is corrupted');
  }
}

function pruneDailyReports(database, userId) {
  database.prepare(
    'DELETE FROM daily_monitor_reports WHERE user_id = ? AND id NOT IN (' +
    'SELECT id FROM daily_monitor_reports WHERE user_id = ? ORDER BY report_date DESC, id DESC LIMIT 90)',
  ).run(userId, userId);
}

export function storeDailyMonitorReport(report, { userId = 'local', filename, now = new Date() } = {}) {
  const reportData = normalizeDailyReport(report, now);
  const timestamp = asDate(now, 'now').toISOString();
  const database = databaseFor(filename);
  database.exec('BEGIN IMMEDIATE');
  try {
    const stored = upsertDailyReport(database, reportData, userId, timestamp);
    pruneDailyReports(database, userId);
    database.exec('COMMIT');
    return stored;
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}

function assertActiveLease(record, leaseToken) {
  if (!leaseToken || !record || record.leaseToken !== leaseToken) {
    fail('monitor run lease is no longer active', 409);
  }
}

export function completeMonitorRun(report, {
  userId = 'local',
  filename,
  now = new Date(),
  leaseToken,
  maxAttempts = MONITOR_MAX_DAILY_ATTEMPTS,
  retryBackoffMs = MONITOR_RETRY_BACKOFF_MS,
} = {}) {
  const instant = asDate(now, 'now');
  const timestamp = instant.toISOString();
  const limit = normalizeAttemptLimit(maxAttempts);
  const reportData = normalizeDailyReport(report, instant);
  const database = databaseFor(filename);
  database.exec('BEGIN IMMEDIATE');
  try {
    const current = readScheduleRecord(database, userId);
    assertActiveLease(current, leaseToken);
    if (reportData.reportDate !== current.attemptDate) {
      fail('daily report date does not match the active monitor attempt', 409);
    }
    const storedReport = upsertDailyReport(database, reportData, userId, timestamp);
    pruneDailyReports(database, userId);
    const storedStatus = String(storedReport.status || 'unavailable');
    const ready = storedStatus === 'ready';
    const exhausted = !ready && current.attemptCount >= limit;
    const retryScheduled = !ready && !exhausted;
    const nextAttemptAt = retryScheduled
      ? new Date(instant.getTime() + retryDelay(current.attemptCount, retryBackoffMs)).toISOString()
      : null;
    const lastRunDate = ready || exhausted ? current.attemptDate : current.lastRunDate;
    const lastError = ready
      ? null
      : exhausted
        ? 'Daily monitor remained ' + storedStatus + ' after ' + current.attemptCount + ' attempts'
        : 'Daily monitor returned ' + storedStatus + '; retry scheduled';
    const result = database.prepare(
      'UPDATE monitor_schedule SET last_run_date = ?, last_completed_at = ?, last_status = ?, last_error = ?, next_attempt_at = ?, ' +
      'lease_token = NULL, lease_expires_at = NULL, updated_at = ? WHERE user_id = ? AND lease_token = ?',
    ).run(lastRunDate, timestamp, storedStatus, lastError, nextAttemptAt, timestamp, userId, leaseToken);
    if (result.changes !== 1) fail('monitor run lease is no longer active', 409);
    const schedule = withoutLeaseToken(readScheduleRecord(database, userId));
    database.exec('COMMIT');
    return { schedule, report: storedReport, retryScheduled, exhausted };
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}

export function markMonitorRunError(error, {
  userId = 'local',
  filename,
  now = new Date(),
  leaseToken,
  maxAttempts = MONITOR_MAX_DAILY_ATTEMPTS,
  retryBackoffMs = MONITOR_RETRY_BACKOFF_MS,
} = {}) {
  const database = databaseFor(filename);
  const instant = asDate(now, 'now');
  const timestamp = instant.toISOString();
  const message = String(error?.message || error || 'daily monitor failed').slice(0, 500);
  const limit = normalizeAttemptLimit(maxAttempts);
  database.exec('BEGIN IMMEDIATE');
  try {
    ensureScheduleRow(database, userId, timestamp);
    const current = readScheduleRecord(database, userId);
    if (!leaseToken) {
      if (current.leaseToken) fail('an active monitor lease requires its lease token', 409);
      database.prepare(
        'UPDATE monitor_schedule SET last_status = ?, last_error = ?, last_completed_at = ?, updated_at = ? WHERE user_id = ?',
      ).run('error', message, timestamp, timestamp, userId);
      const schedule = withoutLeaseToken(readScheduleRecord(database, userId));
      database.exec('COMMIT');
      return schedule;
    }
    assertActiveLease(current, leaseToken);
    const exhausted = current.attemptCount >= limit;
    const nextAttemptAt = exhausted
      ? null
      : new Date(instant.getTime() + retryDelay(current.attemptCount, retryBackoffMs)).toISOString();
    const lastRunDate = exhausted ? current.attemptDate : current.lastRunDate;
    const finalMessage = exhausted
      ? message + ' (daily retry limit reached)'
      : message + ' (retry scheduled)';
    const result = database.prepare(
      'UPDATE monitor_schedule SET last_run_date = ?, last_completed_at = ?, last_status = ?, last_error = ?, next_attempt_at = ?, ' +
      'lease_token = NULL, lease_expires_at = NULL, updated_at = ? WHERE user_id = ? AND lease_token = ?',
    ).run(lastRunDate, timestamp, 'error', finalMessage.slice(0, 500), nextAttemptAt, timestamp, userId, leaseToken);
    if (result.changes !== 1) fail('monitor run lease is no longer active', 409);
    const schedule = withoutLeaseToken(readScheduleRecord(database, userId));
    database.exec('COMMIT');
    return schedule;
  } catch (transactionError) {
    database.exec('ROLLBACK');
    throw transactionError;
  }
}

export function listDailyMonitorReports({ userId = 'local', limit = 14, filename } = {}) {
  const safeLimit = Math.max(1, Math.min(90, Number(limit) || 14));
  return databaseFor(filename).prepare(
    'SELECT report_date AS reportDate, status, generated_at AS generatedAt, created_at AS createdAt ' +
    'FROM daily_monitor_reports WHERE user_id = ? ORDER BY report_date DESC, id DESC LIMIT ?',
  ).all(userId, safeLimit);
}

export function getDailyMonitorReport(date, { userId = 'local', filename } = {}) {
  const requestedDate = normalizeCalendarDate(date, 'date');
  const row = databaseFor(filename).prepare(
    'SELECT report_json AS report FROM daily_monitor_reports WHERE user_id = ? AND report_date = ?',
  ).get(userId, requestedDate);
  if (!row) fail('daily report not found', 404);
  try {
    return JSON.parse(row.report);
  } catch {
    fail('daily report payload is corrupted');
  }
}

export { REPORT_TIME_ZONE };