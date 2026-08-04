import { randomUUID } from 'node:crypto';
import { getDatabase } from '../data/database.js';

const LIMITS = { holdings: 200, watchlist: 500, plans: 200, reminders: 200, transactions: 2000 };
const EMPTY_STATE = { revision: 0, holdings: [], watchlist: [], settings: {}, plans: [], reminders: [], transactions: [] };

function fail(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  throw error;
}

function list(value, key) {
  if (value == null) return [];
  if (!Array.isArray(value)) fail(`${key} must be an array`);
  if (value.length > LIMITS[key]) fail(`${key} exceeds the limit of ${LIMITS[key]}`);
  return value;
}

function number(value, fallback = 0, min = -Infinity, max = Infinity) {
  if (value == null || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) fail('portfolio contains an invalid number');
  return parsed;
}

function code(value) {
  const normalized = String(value ?? '').trim().replace(/\.0+$/, '').padStart(6, '0');
  if (!/^\d{6}$/.test(normalized)) fail(`invalid fund code: ${value}`);
  return normalized;
}

function normalizePlanSnapshot(value) {
  if (!value || typeof value !== 'object') return null;
  try {
    const serialized = JSON.stringify(value);
    if (serialized.length > 24_000) fail('holding plan snapshot exceeds 24KB');
    return JSON.parse(serialized);
  } catch (error) {
    if (error?.status) throw error;
    fail('holding plan snapshot must be JSON serializable');
  }
}

function normalizeHolding(item) {
  if (!item || typeof item !== 'object') fail('holding must be an object');
  const planValue = item.plan;
  const planSnapshot = planValue && typeof planValue === 'object'
    ? normalizePlanSnapshot(planValue)
    : normalizePlanSnapshot(item.planSnapshot);
  return {
    id: String(item.id || randomUUID()),
    code: code(item.code),
    name: String(item.name || item.code || '').slice(0, 120),
    type: String(item.type || '基金').slice(0, 40),
    shares: number(item.shares, 0, 0, 1e12),
    cost: number(item.cost, 0, 0, 1e12),
    latestNav: number(item.latestNav, 0, 0, 1e9),
    navDate: item.navDate ? String(item.navDate).slice(0, 40) : '',
    targetWeight: number(item.targetWeight, 0, 0, 1),
    plan: planValue && typeof planValue === 'object'
      ? String(planValue.actionLabel || planValue.status || '').slice(0, 120)
      : String(planValue || '').slice(0, 500),
    planSnapshot,
    updatedAt: item.updatedAt ? String(item.updatedAt).slice(0, 40) : new Date().toISOString(),
  };
}
function normalizeSettings(value) {
  const input = value && typeof value === 'object' ? value : {};
  return {
    cash: number(input.cash, 0, 0, 1e15),
    reserve: number(input.reserve, 0, 0, 1e15),
    maxWeight: number(input.maxWeight, 0.35, 0, 1),
    lossTolerance: number(input.lossTolerance, 0.12, 0, 1),
  };
}

function normalizeWatchlistItem(item) {
  const source = item && typeof item === 'object' ? item : { code: item };
  const normalized = {
    code: code(source.code),
    name: String(source.name || source.code || '').slice(0, 120),
    type: String(source.type || '基金').slice(0, 40),
  };
  if (source.latestNav !== undefined && source.latestNav !== null && source.latestNav !== '') {
    normalized.latestNav = number(source.latestNav, 0, 0, 1e9);
  }
  if (source.navDate) normalized.navDate = String(source.navDate).slice(0, 40);
  if (source.score !== undefined && source.score !== null && source.score !== '') {
    normalized.score = number(source.score, 0, -1e6, 1e6);
  }
  if (source.riskLevel) normalized.riskLevel = String(source.riskLevel).slice(0, 40);
  if (source.signal && typeof source.signal === 'object') {
    normalized.signal = {
      label: String(source.signal.label || '').slice(0, 80),
      tone: String(source.signal.tone || '').slice(0, 30),
    };
  }
  if (source.addedAt) normalized.addedAt = String(source.addedAt).slice(0, 40);
  return normalized;
}

function normalizeWatchlist(value) {
  const items = list(value, 'watchlist');
  const seen = new Set();
  const normalized = [];
  for (const item of items) {
    const next = normalizeWatchlistItem(item);
    if (seen.has(next.code)) continue;
    seen.add(next.code);
    normalized.push(next);
  }
  return normalized;
}

function normalizeState(input = {}) {
  const holdings = list(input.holdings, 'holdings').map(normalizeHolding);
  const seen = new Set();
  for (const holding of holdings) {
    if (seen.has(holding.code)) fail(`duplicate fund code: ${holding.code}`);
    seen.add(holding.code);
  }
  const watchlist = normalizeWatchlist(input.watchlist);
  return {
    holdings,
    watchlist,
    settings: normalizeSettings(input.settings),
    plans: list(input.plans, 'plans').map((plan) => ({ ...plan, id: String(plan.id || randomUUID()) })),
    reminders: list(input.reminders, 'reminders').map((reminder) => ({ ...reminder, id: String(reminder.id || randomUUID()) })),
    transactions: list(input.transactions, 'transactions').map((transaction) => ({ ...transaction, id: String(transaction.id || randomUUID()) })),
  };
}

function dbFor(filename) { return getDatabase(filename); }

function rowToState(row) {
  if (!row) return { schemaVersion: 1, hasData: false, updatedAt: null, ...EMPTY_STATE };
  const parse = (value, fallback) => { try { return JSON.parse(value); } catch { return fallback; } };
  return {
    schemaVersion: 1,
    hasData: true,
    revision: Number(row.revision || 0),
    updatedAt: row.updated_at,
    holdings: parse(row.holdings_json, []),
    watchlist: normalizeWatchlist(parse(row.watchlist_json, [])),
    settings: parse(row.settings_json, {}),
    plans: parse(row.plans_json, []),
    reminders: parse(row.reminders_json, []),
    transactions: parse(row.transactions_json, []),
  };
}

export function getPortfolioState({ userId = 'local', filename } = {}) {
  const row = dbFor(filename).prepare('SELECT * FROM portfolio_state WHERE user_id = ?').get(userId);
  return rowToState(row);
}

export function savePortfolioState(input = {}, { userId = 'local', eventType = 'portfolio.save', filename, expectedRevision, backupBefore = false } = {}) {
  const inputBytes = Buffer.byteLength(JSON.stringify(input || {}), 'utf8');
  if (inputBytes > 480_000) fail('portfolio payload exceeds 480KB', 413);
  const database = dbFor(filename);
  database.exec('BEGIN IMMEDIATE');
  try {
    const existing = rowToState(database.prepare('SELECT * FROM portfolio_state WHERE user_id = ?').get(userId));
    const currentRevision = Number.isInteger(Number(existing.revision)) ? Number(existing.revision) : 0;
    const suppliedRevision = expectedRevision ?? input?.revision;
    if (suppliedRevision !== undefined && suppliedRevision !== null && suppliedRevision !== '') {
      const parsedRevision = Number(suppliedRevision);
      if (!Number.isInteger(parsedRevision) || parsedRevision !== currentRevision) {
        fail('portfolio revision conflict; reload the latest state before saving', 409);
      }
    }
    const source = { ...existing };
    const fields = ['holdings', 'watchlist', 'settings', 'plans', 'reminders', 'transactions'];
    const changedFields = fields.filter((key) => Object.prototype.hasOwnProperty.call(input || {}, key));
    for (const key of changedFields) source[key] = input[key];
    const state = normalizeState(source);
    const updatedAt = new Date().toISOString();
    const revision = currentRevision + 1;
    const payload = JSON.stringify({ schemaVersion: 1, hasData: existing.hasData, revision: currentRevision, updatedAt: existing.updatedAt, ...existing });
    if (backupBefore) {
      database.prepare('INSERT INTO portfolio_backups (user_id, payload_json, created_at) VALUES (?, ?, ?)')
        .run(userId, payload, updatedAt);
    }
    database.prepare(
      'INSERT INTO portfolio_state (user_id, holdings_json, watchlist_json, settings_json, plans_json, reminders_json, transactions_json, revision, updated_at) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ' +
      'ON CONFLICT(user_id) DO UPDATE SET holdings_json=excluded.holdings_json, watchlist_json=excluded.watchlist_json, ' +
      'settings_json=excluded.settings_json, plans_json=excluded.plans_json, reminders_json=excluded.reminders_json, ' +
      'transactions_json=excluded.transactions_json, revision=excluded.revision, updated_at=excluded.updated_at',
    ).run(
      userId, JSON.stringify(state.holdings), JSON.stringify(state.watchlist), JSON.stringify(state.settings),
      JSON.stringify(state.plans), JSON.stringify(state.reminders), JSON.stringify(state.transactions), revision, updatedAt,
    );
    database.prepare('INSERT INTO audit_events (user_id, event_type, payload_json, created_at) VALUES (?, ?, ?, ?)')
      .run(userId, eventType, JSON.stringify({
        revision,
        changedFields,
        counts: {
          holdings: state.holdings.length,
          watchlist: state.watchlist.length,
          plans: state.plans.length,
          reminders: state.reminders.length,
          transactions: state.transactions.length,
        },
      }), updatedAt);
    database.prepare(
      'DELETE FROM audit_events WHERE user_id = ? AND id NOT IN ' +
      '(SELECT id FROM audit_events WHERE user_id = ? ORDER BY id DESC LIMIT 1000)',
    ).run(userId, userId);
    if (backupBefore) {
      database.prepare(
        'DELETE FROM portfolio_backups WHERE user_id = ? AND id NOT IN ' +
        '(SELECT id FROM portfolio_backups WHERE user_id = ? ORDER BY id DESC LIMIT 20)',
      ).run(userId, userId);
    }
    database.exec('COMMIT');
    return { schemaVersion: 1, hasData: true, revision, updatedAt, ...state };
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}

export function recordForecastEvaluation(input = {}, { userId = 'local', filename } = {}) {
  const normalizedCode = code(input.code);
  const horizon = Number(input.horizon);
  const probability = Number(input.predictedProbability);
  const actualReturn = Number(input.actualReturn);
  const predictedReturn = input.predictedReturn == null || input.predictedReturn === '' ? null : Number(input.predictedReturn);
  if (!Number.isInteger(horizon) || horizon < 3 || horizon > 252) fail('horizon must be an integer between 3 and 252');
  if (!Number.isFinite(probability) || probability < 0 || probability > 1) fail('predictedProbability must be between 0 and 1');
  if (!Number.isFinite(actualReturn) || actualReturn < -1 || actualReturn > 10) fail('actualReturn is outside the allowed range');
  if (predictedReturn !== null && (!Number.isFinite(predictedReturn) || predictedReturn < -1 || predictedReturn > 10)) fail('predictedReturn is outside the allowed range');
  const signalDate = String(input.signalDate || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(signalDate)) fail('signalDate must use YYYY-MM-DD format');
  if (signalDate > todayShanghai()) fail('signalDate cannot be in the future');
  const createdAt = new Date().toISOString();
  const database = dbFor(filename);
  database.prepare('INSERT INTO forecast_evaluations (user_id, code, horizon, signal_date, predicted_probability, predicted_return, actual_return, model_version, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(userId, normalizedCode, horizon, signalDate, probability, predictedReturn, actualReturn, String(input.modelVersion || 'unknown').slice(0, 80), createdAt);
  return { code: normalizedCode, horizon, signalDate, predictedProbability: probability, predictedReturn, actualReturn, createdAt };
}

function todayShanghai() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

export function recordForecastPredictions({ code: rawCode, signalDate, forecasts = [], history = [], modelVersion = 'unknown', dataVersion = 'unknown' } = {}, { userId = 'local', filename } = {}) {
  const normalizedCode = code(rawCode);
  const date = String(signalDate || '').slice(0, 10);
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(date)) fail('signalDate must use YYYY-MM-DD format');
  if (date > todayShanghai()) fail('signalDate cannot be in the future');
  const cleanVersion = String(dataVersion || 'unknown').slice(0, 160);
  const cleanModel = String(modelVersion || 'unknown').slice(0, 80);
  const cleanForecasts = Array.isArray(forecasts) ? forecasts.filter((item) => item?.status === 'ready') : [];
  const cleanHistory = Array.isArray(history) ? history.filter((item) => item && item.date && Number.isFinite(Number(item.nav)) && Number(item.nav) > 0) : [];
  const database = dbFor(filename);
  let inserted = 0;
  let settled = 0;
  let pending = 0;
  database.exec('BEGIN IMMEDIATE');
  try {
    for (const forecast of cleanForecasts) {
      const horizon = Number(forecast.horizon);
      const probability = Number(forecast.directionProbability);
      const predictedReturn = forecast.expectedReturn == null ? null : Number(forecast.expectedReturn);
      if (!Number.isInteger(horizon) || horizon < 3 || horizon > 252) continue;
      if (!Number.isFinite(probability) || probability < 0 || probability > 1) continue;
      if (predictedReturn !== null && (!Number.isFinite(predictedReturn) || predictedReturn < -1 || predictedReturn > 10)) continue;
      const result = database.prepare(
        'INSERT OR IGNORE INTO forecast_predictions ' +
        '(user_id, code, horizon, signal_date, predicted_probability, predicted_return, model_version, data_version, created_at) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      ).run(userId, normalizedCode, horizon, date, probability, predictedReturn, cleanModel, cleanVersion, new Date().toISOString());
      inserted += Number(result.changes || 0);
    }
    const rows = database.prepare(
      'SELECT id, horizon, signal_date AS signalDate FROM forecast_predictions ' +
      'WHERE user_id = ? AND code = ? AND actual_return IS NULL',
    ).all(userId, normalizedCode);
    const positions = new Map(cleanHistory.map((item, index) => [String(item.date).slice(0, 10), { index, nav: Number(item.nav) }]));
    for (const row of rows) {
      const start = positions.get(String(row.signalDate).slice(0, 10));
      const finish = start ? cleanHistory[start.index + Number(row.horizon)] : null;
      if (!start || !finish || !Number.isFinite(finish.nav) || finish.nav <= 0) continue;
      const actualReturn = finish.nav / start.nav - 1;
      database.prepare('UPDATE forecast_predictions SET actual_return = ?, settled_at = ? WHERE id = ?')
        .run(actualReturn, new Date().toISOString(), row.id);
      settled += 1;
    }
    pending = Number(database.prepare(
      'SELECT COUNT(*) AS count FROM forecast_predictions WHERE user_id = ? AND code = ? AND actual_return IS NULL',
    ).get(userId, normalizedCode)?.count || 0);
    database.exec('COMMIT');
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
  return { inserted, settled, pending };
}
export function getForecastPerformance({ userId = 'local', code: requestedCode = '', horizon, filename } = {}) {
  const database = dbFor(filename);
  const clauses = ['user_id = ?'];
  const params = [userId];
  if (requestedCode) { clauses.push('code = ?'); params.push(code(requestedCode)); }
  if (horizon !== undefined && horizon !== null && horizon !== '') {
    const parsed = Number(horizon);
    if (!Number.isInteger(parsed) || parsed < 3 || parsed > 252) fail('horizon must be an integer between 3 and 252');
    clauses.push('horizon = ?');
    params.push(parsed);
  }
  const manualRows = database.prepare(
    'SELECT code, horizon, predicted_probability AS predictedProbability, predicted_return AS predictedReturn, ' +
    'actual_return AS actualReturn, model_version AS modelVersion, signal_date AS signalDate, created_at AS createdAt ' +
    'FROM forecast_evaluations WHERE ' + clauses.join(' AND ') + ' ORDER BY id DESC LIMIT 2000',
  ).all(...params).map((row) => ({ ...row, source: 'manual' }));
  const generatedRows = database.prepare(
    'SELECT code, horizon, predicted_probability AS predictedProbability, predicted_return AS predictedReturn, ' +
    'actual_return AS actualReturn, model_version AS modelVersion, signal_date AS signalDate, created_at AS createdAt ' +
    'FROM forecast_predictions WHERE ' + clauses.join(' AND ') + ' AND actual_return IS NOT NULL ' +
    'ORDER BY id DESC LIMIT 2000',
  ).all(...params).map((row) => ({ ...row, source: 'generated' }));
  const rows = [...manualRows, ...generatedRows]
    .sort((left, right) => String(right.createdAt || '').localeCompare(String(left.createdAt || '')))
    .slice(0, 2000);
  const pendingClauses = clauses.map((item) => item === 'user_id = ?' ? item : item);
  const pendingParams = [...params];
  const pending = database.prepare(
    'SELECT COUNT(*) AS count FROM forecast_predictions WHERE ' + pendingClauses.join(' AND ') + ' AND actual_return IS NULL',
  ).get(...pendingParams);
  const groups = new Map();
  for (const row of rows) {
    const key = String(row.horizon);
    const group = groups.get(key) || { horizon: row.horizon, samples: 0, directionalCorrect: 0, brierSum: 0, absoluteErrorSum: 0, errorSamples: 0 };
    const actualUp = row.actualReturn > 0;
    group.samples += 1;
    group.directionalCorrect += (row.predictedProbability >= 0.5) === actualUp ? 1 : 0;
    group.brierSum += (row.predictedProbability - (actualUp ? 1 : 0)) ** 2;
    if (row.predictedReturn !== null) {
      group.absoluteErrorSum += Math.abs(row.predictedReturn - row.actualReturn);
      group.errorSamples += 1;
    }
    groups.set(key, group);
  }
  const summary = [...groups.values()]
    .sort((a, b) => a.horizon - b.horizon)
    .map((group) => ({
      horizon: group.horizon,
      samples: group.samples,
      directionalAccuracy: group.directionalCorrect / group.samples,
      brierScore: group.brierSum / group.samples,
      meanAbsoluteError: group.errorSamples ? group.absoluteErrorSum / group.errorSamples : null,
    }));
  return { samples: rows.length, pending: Number(pending?.count || 0), summary, recent: rows.slice(0, 50) };
}
export function getAuditEvents({ userId = 'local', limit = 100, filename } = {}) {
  const safeLimit = Math.max(1, Math.min(500, Number(limit) || 100));
  return dbFor(filename).prepare('SELECT id, event_type AS eventType, payload_json AS payload, created_at AS createdAt FROM audit_events WHERE user_id = ? ORDER BY id DESC LIMIT ?').all(userId, safeLimit).map((row) => {
    try { return { ...row, payload: JSON.parse(row.payload) }; } catch { return { ...row, payload: null }; }
  });
}
export function exportPortfolioState({ userId = 'local', filename } = {}) {
  return { ...getPortfolioState({ userId, filename }), schemaVersion: 1, exportedAt: new Date().toISOString(), userId };
}

export function getDuePortfolioReminders({ userId = 'local', date = todayShanghai(), filename } = {}) {
  const reminders = getPortfolioState({ userId, filename }).reminders;
  return reminders.filter((item) => item && item.date && String(item.date).slice(0, 10) <= date && item.dismissedAt == null);
}

export function dismissPortfolioReminder(id, { userId = 'local', filename } = {}) {
  const current = getPortfolioState({ userId, filename });
  const reminderId = String(id || '');
  const reminders = current.reminders.map((item) => item.id === reminderId ? { ...item, dismissedAt: new Date().toISOString() } : item);
  return savePortfolioState({ reminders }, { userId, filename, expectedRevision: current.revision, eventType: 'portfolio.reminder.dismiss' });
}
export function importPortfolioState(input = {}, { userId = 'local', filename } = {}) {
  const { revision: _importedRevision, ...state } = input || {};
  return savePortfolioState(state, { userId, filename, eventType: 'portfolio.import', backupBefore: true });
}

export function listPortfolioBackups({ userId = 'local', limit = 20, filename } = {}) {
  const safeLimit = Math.max(1, Math.min(20, Number(limit) || 20));
  return dbFor(filename)
    .prepare('SELECT id, created_at AS createdAt, payload_json AS payload FROM portfolio_backups WHERE user_id = ? ORDER BY id DESC LIMIT ?')
    .all(userId, safeLimit)
    .map((row) => {
      let payload = null;
      try { payload = JSON.parse(row.payload); } catch { /* corrupted backup remains listed */ }
      return {
        id: row.id,
        createdAt: row.createdAt,
        revision: Number(payload?.revision || 0),
        holdings: Array.isArray(payload?.holdings) ? payload.holdings.length : 0,
        watchlist: Array.isArray(payload?.watchlist) ? payload.watchlist.length : 0,
        payload,
      };
    });
}

export function restorePortfolioBackup(id, { userId = 'local', filename } = {}) {
  const backupId = Number(id);
  if (!Number.isInteger(backupId) || backupId < 1) fail('backup id is invalid');
  const database = dbFor(filename);
  const row = database.prepare('SELECT payload_json AS payload FROM portfolio_backups WHERE user_id = ? AND id = ?').get(userId, backupId);
  if (!row) fail('backup not found', 404);
  let payload;
  try { payload = JSON.parse(row.payload); } catch { fail('backup payload is corrupted'); }
  const { revision: _backupRevision, ...state } = payload || {};
  return savePortfolioState(state, { userId, filename, eventType: 'portfolio.restore', backupBefore: true });
}
export function recordPortfolioTransaction(input = {}, { userId = 'local', filename } = {}) {
  const transactionType = String(input.type || '').toLowerCase();
  const allowed = new Set(['buy', 'sell', 'subscribe', 'redeem', 'deposit', 'withdrawal', 'dividend', 'fee']);
  if (!allowed.has(transactionType)) fail(`unsupported transaction type: ${input.type}`);
  const transaction = {
    id: String(input.id || randomUUID()),
    type: transactionType,
    code: input.code ? code(input.code) : '',
    units: number(input.units, 0, 0, 1e12),
    nav: number(input.nav, 0, 0, 1e9),
    amount: number(input.amount, 0, 0, 1e15),
    fee: number(input.fee, 0, 0, 1e15),
    executedAt: input.executedAt ? String(input.executedAt).slice(0, 40) : new Date().toISOString(),
    note: String(input.note || '').slice(0, 500),
  };
  const current = getPortfolioState({ userId, filename });
  return savePortfolioState({ ...current, transactions: [...current.transactions, transaction] }, { userId, filename, eventType: `portfolio.transaction.${transactionType}` });
}

export { normalizeState };
