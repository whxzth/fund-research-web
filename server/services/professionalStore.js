import { getDatabase } from '../data/database.js';

const CODE_PATTERN = /^\d{6}$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const MAX_JSON = 800_000;

function fail(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  throw error;
}

function code(value) {
  const normalized = String(value ?? '').trim().replace(/\.0+$/, '').padStart(6, '0');
  if (!CODE_PATTERN.test(normalized)) fail('fund code must contain exactly six digits');
  return normalized;
}

function date(value, field, required = false) {
  if (value === undefined || value === null || value === '') {
    if (required) fail(field + ' is required');
    return null;
  }
  const normalized = String(value);
  if (!DATE_PATTERN.test(normalized) || Number.isNaN(new Date(normalized + 'T00:00:00Z').getTime())) fail(field + ' must use YYYY-MM-DD format');
  return normalized;
}

function json(value, fallback, field) {
  const normalized = value === undefined ? fallback : value;
  let text;
  try { text = JSON.stringify(normalized); } catch { fail(field + ' must be JSON serializable'); }
  if (text.length > MAX_JSON) fail(field + ' exceeds the payload limit');
  return { value: normalized, text };
}

function parse(value, fallback) {
  try { return value ? JSON.parse(value) : fallback; } catch { return fallback; }
}

function rowToDisclosure(row) {
  return {
    code: row.fund_code,
    reportDate: row.report_date,
    announcementDate: row.announcement_date,
    source: { id: row.source_id, url: row.source_url || null },
    coverageRatio: row.coverage_ratio,
    dataStatus: row.data_status,
    holdings: parse(row.holdings_json, []),
    exposures: parse(row.exposures_json, {}),
    warnings: parse(row.warnings_json, []),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listFundDisclosures(fundCode, { limit = 8, filename } = {}) {
  const normalizedCode = code(fundCode);
  const bounded = Math.min(24, Math.max(1, Number(limit) || 8));
  const db = getDatabase(filename);
  return db.prepare('SELECT * FROM fund_disclosures WHERE fund_code = ? ORDER BY report_date DESC, announcement_date DESC LIMIT ?')
    .all(normalizedCode, bounded).map(rowToDisclosure);
}

export function saveFundDisclosure(fundCode, input = {}, { filename } = {}) {
  const normalizedCode = code(fundCode);
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('disclosure must be a JSON object');
  const reportDate = date(input.reportDate, 'reportDate', true);
  const announcementDate = date(input.announcementDate, 'announcementDate');
  const source = input.source && typeof input.source === 'object' ? input.source : {};
  const sourceId = String(source.id || input.sourceId || 'user-supplied').slice(0, 120);
  const sourceUrl = source.url ? String(source.url).slice(0, 500) : input.sourceUrl ? String(input.sourceUrl).slice(0, 500) : null;
  const holdings = Array.isArray(input.holdings) ? input.holdings : [];
  const exposures = input.exposures && typeof input.exposures === 'object' ? input.exposures : {};
  const coverageRatio = input.coverageRatio === undefined || input.coverageRatio === null || input.coverageRatio === ''
    ? null : Number(input.coverageRatio);
  if (coverageRatio !== null && (!Number.isFinite(coverageRatio) || coverageRatio < 0 || coverageRatio > 1)) fail('coverageRatio must be between 0 and 1');
  const dataStatus = ['ready', 'partial', 'unavailable'].includes(String(input.dataStatus)) ? String(input.dataStatus) : holdings.length ? 'partial' : 'unavailable';
  const holdingsJson = json(holdings, [], 'holdings');
  const exposuresJson = json(exposures, {}, 'exposures');
  const warningsJson = json(Array.isArray(input.warnings) ? input.warnings.slice(0, 50) : [], [], 'warnings');
  const now = new Date().toISOString();
  const db = getDatabase(filename);
  db.prepare('INSERT INTO fund_disclosures (fund_code, report_date, announcement_date, source_id, source_url, coverage_ratio, data_status, holdings_json, exposures_json, warnings_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(fund_code, report_date, source_id) DO UPDATE SET announcement_date=excluded.announcement_date, source_url=excluded.source_url, coverage_ratio=excluded.coverage_ratio, data_status=excluded.data_status, holdings_json=excluded.holdings_json, exposures_json=excluded.exposures_json, warnings_json=excluded.warnings_json, updated_at=excluded.updated_at')
    .run(normalizedCode, reportDate, announcementDate, sourceId, sourceUrl, coverageRatio, dataStatus, holdingsJson.text, exposuresJson.text, warningsJson.text, now, now);
  return listFundDisclosures(normalizedCode, { limit: 24, filename });
}

export function recordResearchRun(input = {}, { filename } = {}) {
  const inputJson = json(input.input || {}, {}, 'input');
  const outputJson = json(input.output || {}, {}, 'output');
  const traceJson = json(input.trace || {}, {}, 'trace');
  const now = String(input.generatedAt || new Date().toISOString());
  const db = getDatabase(filename);
  const result = db.prepare('INSERT INTO research_model_runs (scope, subject_code, data_as_of, generated_at, model_version, calculation_version, rule_version, data_status, input_json, output_json, trace_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(String(input.scope || 'fund').slice(0, 80), input.subjectCode ? code(input.subjectCode) : null, input.dataAsOf ? date(input.dataAsOf, 'dataAsOf') : null, now, String(input.modelVersion || 'unknown').slice(0, 120), String(input.calculationVersion || 'unknown').slice(0, 120), String(input.ruleVersion || 'unknown').slice(0, 120), String(input.dataStatus || 'unknown').slice(0, 20), inputJson.text, outputJson.text, traceJson.text, now);
  return { id: Number(result.lastInsertRowid), generatedAt: now };
}

export function recordSignals(codeValue, governance, { filename } = {}) {
  const normalizedCode = code(codeValue);
  const decisions = Array.isArray(governance?.decisions) ? governance.decisions : [];
  const db = getDatabase(filename);
  const now = governance?.generatedAt || new Date().toISOString();
  const insert = db.prepare('INSERT INTO signal_records (fund_code, horizon, action, event_probability, confidence, data_completeness, data_status, generated_at, expires_at, payload_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  for (const item of decisions) {
    const payload = json(item, {}, 'signal').text;
    insert.run(normalizedCode, Number(item.horizon) || 0, String(item.action || 'wait'), item.eventProbability ?? null, item.confidence ?? null, item.dataCompleteness ?? null, String(item.dataStatus || governance.status || 'unknown'), now, item.expiresAt || null, payload, now);
  }
  return { inserted: decisions.length };
}

export function listRecentSignals(codeValue, { limit = 24, filename } = {}) {
  const normalizedCode = code(codeValue);
  const bounded = Math.min(100, Math.max(1, Number(limit) || 24));
  const db = getDatabase(filename);
  return db.prepare('SELECT * FROM signal_records WHERE fund_code = ? ORDER BY generated_at DESC, id DESC LIMIT ?').all(normalizedCode, bounded).map((row) => ({ ...parse(row.payload_json, {}), id: row.id, code: row.fund_code, horizon: row.horizon, action: row.action, generatedAt: row.generated_at, createdAt: row.created_at }));
}

export function recordPortfolioRiskSnapshot(input = {}, { filename } = {}) {
  const payload = json(input.payload || input.report || {}, {}, 'portfolio risk');
  const trace = json(input.trace || {}, {}, 'portfolio trace');
  const now = String(input.generatedAt || new Date().toISOString());
  const db = getDatabase(filename);
  const result = db.prepare('INSERT INTO portfolio_risk_snapshots (portfolio_id, data_as_of, generated_at, data_status, payload_json, trace_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(String(input.portfolioId || 'local').slice(0, 120), input.dataAsOf || null, now, String(input.dataStatus || 'unknown'), payload.text, trace.text, now);
  return { id: Number(result.lastInsertRowid), generatedAt: now };
}

export function recordBacktestRun(input = {}, { filename } = {}) {
  const parameters = json(input.parameters || {}, {}, 'backtest parameters');
  const resultJson = json(input.result || {}, {}, 'backtest result');
  const validation = json(input.validation || {}, {}, 'backtest validation');
  const now = String(input.generatedAt || new Date().toISOString());
  const normalizedCode = code(input.code);
  const db = getDatabase(filename);
  const result = db.prepare('INSERT INTO backtest_runs (fund_code, strategy, start_date, end_date, generated_at, data_status, parameters_json, result_json, validation_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(normalizedCode, String(input.strategy || 'signal'), date(input.startDate, 'startDate', true), date(input.endDate, 'endDate', true), now, String(input.dataStatus || 'unknown'), parameters.text, resultJson.text, validation.text, now);
  return { id: Number(result.lastInsertRowid), generatedAt: now };
}

