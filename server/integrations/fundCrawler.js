import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const serverDirectory = path.dirname(fileURLToPath(import.meta.url));
const projectDirectory = path.resolve(serverDirectory, '..', '..');
const crawlerDirectory = path.resolve(projectDirectory, 'integrations', 'FundCrawler-Release');
const resultPath = path.join(crawlerDirectory, 'result', 'result.csv');
const originalCrawlerDirectory = process.env.FUND_CRAWLER_SOURCE || 'C:\\Users\\36987\\Downloads\\FundCrawler-Release';
const originalResultPath = path.join(originalCrawlerDirectory, 'result', 'result.csv');
const PYTHON_MODES = Object.freeze({
  TT_BASIC: 'TT_BASIC',
  TT_STANDARD: 'TT_STANDARD',
  TT_MS_FULL: 'TT_MS_FULL',
});
const MAX_ROWS = 23_529;
const MAX_LOG_LINES = 160;
const DATA_ERROR_VALUES = new Set(['', 'DATA_ERROR', 'NO_DATA', 'DATA_IGNORE', '---', '--']);
const COLUMNS = Object.freeze({
  code: '基金代码',
  name: '基金简称',
  morningstarId: '(晨星)基金代码',
  type: '基金类型',
  size: '资产规模(亿)',
  company: '基金管理人',
  nav: '基金净值',
  manager: '基金经理(最近连续最长任职)',
  appointment: '基金经理的上任时间',
  managementFee: '管理费率(每年)',
  custodyFee: '托管费率(每年)',
  salesFee: '销售服务费率(每年)',
  std3y: '标准差(近三年)',
  sharpe3y: '夏普比率(近三年)',
  return5y: '五年回报(年化)',
  return10y: '十年回报(年化)',
  std5y: '标准差(五年%)',
  std10y: '标准差(十年%)',
  sharpe5y: '夏普比率(五年)',
  sharpe10y: '夏普比率(十年)',
  alpha: '阿尔法系数(相对于基准指数%)',
  beta: '贝塔系数(相对于基准指数)',
  rSquared: 'R平方(相对于基准指数)',
});

let rowsCache = { mtimeMs: 0, rows: [], headers: [] };
let activeJob = null;
let jobCounter = 0;

function parseCsvRecords(text) {
  const records = [];
  let record = [];
  let field = '';
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    const next = text[index + 1];
    if (quoted) {
      if (char === '"' && next === '"') {
        field += '"';
        index += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        field += char;
      }
    } else if (char === '"' && field.length === 0) {
      quoted = true;
    } else if (char === ',') {
      record.push(field);
      field = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && next === '\n') index += 1;
      record.push(field);
      if (record.some((value) => value !== '')) records.push(record);
      record = [];
      field = '';
    } else {
      field += char;
    }
  }
  if (field.length || record.length) {
    record.push(field);
    if (record.some((value) => value !== '')) records.push(record);
  }
  return records;
}

function parseCsv(text) {
  const records = parseCsvRecords(String(text || '').replace(/^\uFEFF/, ''));
  if (!records.length) return { headers: [], rows: [] };
  const headers = records[0].map((header) => header.trim());
  const rows = records.slice(1).map((values) => Object.fromEntries(headers.map((header, index) => [header, values[index] ?? ''])));
  return { headers, rows };
}

function loadRows(force = false) {
  if (!existsSync(resultPath)) {
    rowsCache = { mtimeMs: 0, rows: [], headers: [] };
    return rowsCache;
  }
  const stats = statSync(resultPath);
  if (!force && rowsCache.mtimeMs === stats.mtimeMs) return rowsCache;
  const parsed = parseCsv(readFileSync(resultPath, 'utf8'));
  rowsCache = { ...parsed, mtimeMs: stats.mtimeMs };
  return rowsCache;
}

function dataValue(row, key) {
  const value = row?.[COLUMNS[key]];
  return typeof value === 'string' ? value.trim() : value ?? '';
}

function numeric(value) {
  if (value === undefined || value === null) return null;
  const text = String(value).trim();
  if (DATA_ERROR_VALUES.has(text)) return null;
  const match = text.replace(/,/g, '').match(/-?\d+(?:\.\d+)?/);
  const number = match ? Number(match[0]) : Number.NaN;
  return Number.isFinite(number) ? number : null;
}

function dateValue(value) {
  const text = String(value || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const timestamp = new Date(`${text}T00:00:00Z`).getTime();
  return Number.isFinite(timestamp) ? timestamp : null;
}

function tenureYears(value) {
  const timestamp = dateValue(value);
  if (!timestamp) return 0;
  return Math.max(0, (Date.now() - timestamp) / 86_400_000 / 365);
}

function totalFee(row) {
  const management = numeric(dataValue(row, 'managementFee'));
  const custody = numeric(dataValue(row, 'custodyFee'));
  const sales = numeric(dataValue(row, 'salesFee')) ?? 0;
  return management === null || custody === null ? null : management + custody + sales;
}

function normalizeRow(row) {
  const result = {
    code: dataValue(row, 'code'),
    name: dataValue(row, 'name'),
    type: dataValue(row, 'type'),
    size: numeric(dataValue(row, 'size')),
    company: dataValue(row, 'company'),
    nav: numeric(dataValue(row, 'nav')),
    manager: dataValue(row, 'manager'),
    appointment: dataValue(row, 'appointment'),
    tenureYears: tenureYears(dataValue(row, 'appointment')),
    managementFee: numeric(dataValue(row, 'managementFee')),
    custodyFee: numeric(dataValue(row, 'custodyFee')),
    salesFee: numeric(dataValue(row, 'salesFee')),
    totalFee: totalFee(row),
    std3y: numeric(dataValue(row, 'std3y')),
    sharpe3y: numeric(dataValue(row, 'sharpe3y')),
    return5y: numeric(dataValue(row, 'return5y')),
    return10y: numeric(dataValue(row, 'return10y')),
    std5y: numeric(dataValue(row, 'std5y')),
    std10y: numeric(dataValue(row, 'std10y')),
    sharpe5y: numeric(dataValue(row, 'sharpe5y')),
    sharpe10y: numeric(dataValue(row, 'sharpe10y')),
    alpha: numeric(dataValue(row, 'alpha')),
    beta: numeric(dataValue(row, 'beta')),
    rSquared: numeric(dataValue(row, 'rSquared')),
  };
  return result;
}

function asCandidate(row, profile, rank) {
  const normalized = normalizeRow(row);
  return {
    ...normalized,
    profile,
    rank,
    selectionReason: profile === 'bond'
      ? '债券型 + 经理任职≥5年 + 规模>20亿 + 三年夏普前40% + 综合费率较低'
      : '偏股/灵活/股票/平衡 + 经理任职≥5年 + 规模>10亿 + 销售服务费为0 + 三年波动率≥10% + 三年夏普前30% + 综合费率较低',
  };
}

function bondCandidates(rows) {
  const types = new Set(['债券型-长债', '债券型-中短债']);
  const keywords = ['纯债', '信用债', '利率债', '中短债'];
  const candidates = rows.filter((row) => {
    const name = dataValue(row, 'name');
    const size = numeric(dataValue(row, 'size'));
    return types.has(dataValue(row, 'type'))
      && keywords.some((keyword) => name.includes(keyword))
      && tenureYears(dataValue(row, 'appointment')) >= 5
      && size !== null && size > 20
      && !name.includes('定开') && !name.includes('定期')
      && numeric(dataValue(row, 'sharpe3y')) !== null
      && totalFee(row) !== null;
  });
  candidates.sort((left, right) => numeric(dataValue(right, 'sharpe3y')) - numeric(dataValue(left, 'sharpe3y')));
  const top = candidates.slice(0, Math.max(1, Math.floor(candidates.length * 0.4)));
  top.sort((left, right) => totalFee(left) - totalFee(right));
  return top.slice(0, 20).map((row, index) => asCandidate(row, 'bond', index + 1));
}

function equityCandidates(rows) {
  const types = new Set(['混合型-偏股', '混合型-灵活', '股票型', '混合型-平衡']);
  const closedKeywords = ['定开', '定期', '持有', '滚动'];
  const candidates = rows.filter((row) => {
    const name = dataValue(row, 'name');
    const size = numeric(dataValue(row, 'size'));
    const salesFee = numeric(dataValue(row, 'salesFee'));
    const std3y = numeric(dataValue(row, 'std3y'));
    return types.has(dataValue(row, 'type'))
      && tenureYears(dataValue(row, 'appointment')) >= 5
      && size !== null && size > 10
      && salesFee === 0
      && !closedKeywords.some((keyword) => name.includes(keyword))
      && numeric(dataValue(row, 'sharpe3y')) !== null
      && totalFee(row) !== null
      && std3y !== null && std3y >= 10;
  });
  candidates.sort((left, right) => numeric(dataValue(right, 'sharpe3y')) - numeric(dataValue(left, 'sharpe3y')));
  const top = candidates.slice(0, Math.max(1, Math.floor(candidates.length * 0.3)));
  top.sort((left, right) => totalFee(left) - totalFee(right));
  return top.slice(0, 20).map((row, index) => asCandidate(row, 'equity', index + 1));
}

export function crawlerPaths() {
  return {
    crawlerDirectory,
    resultPath,
    originalCrawlerDirectory,
    originalResultPath,
  };
}

export function getCrawlerStatus() {
  const loaded = loadRows();
  const installed = existsSync(path.join(crawlerDirectory, 'run.py'));
  const resultExists = existsSync(resultPath);
  const originalExists = existsSync(originalResultPath);
  const requiredColumns = [COLUMNS.code, COLUMNS.name, COLUMNS.type, COLUMNS.nav, COLUMNS.managementFee, COLUMNS.custodyFee, COLUMNS.salesFee];
  const schemaValid = requiredColumns.every((column) => loaded.headers.includes(column));
  const lastModified = resultExists ? statSync(resultPath).mtime : null;
  const ageDays = lastModified ? Math.max(0, (Date.now() - lastModified.getTime()) / 86_400_000) : null;
  let status = 'not_configured';
  if (installed && !resultExists) status = 'ready_without_result';
  else if (resultExists && (!schemaValid || loaded.rows.length === 0)) status = 'invalid';
  else if (resultExists && ageDays > 30) status = 'stale';
  else if (resultExists) status = 'available';
  return {
    installed,
    crawlerDirectory,
    resultPath,
    resultExists,
    originalResultAvailable: originalExists,
    rowCount: loaded.rows.length,
    columns: loaded.headers,
    schemaValid,
    ageDays: ageDays === null ? null : Math.round(ageDays * 10) / 10,
    status,
    lastModified: lastModified ? lastModified.toISOString() : null,
    fields: Object.values(PYTHON_MODES),
    job: activeJob ? { ...activeJob, logs: activeJob.logs.slice(-20) } : null,
    capabilities: {
      ttBasic: '基础概况、经理和净值',
      ttStandard: '基础数据 + 三年标准差和夏普比率',
      ttMsFull: '天天基金 + 晨星五年/十年风险收益指标',
      rerunErrors: true,
      resultAnalysis: true,
    },
  };
}
export function syncOriginalResult() {
  if (!existsSync(originalResultPath)) {
    return { copied: false, message: '原文件夹中还没有 result/result.csv。请先运行原爬虫或本网站的爬取任务。' };
  }
  mkdirSync(path.dirname(resultPath), { recursive: true });
  copyFileSync(originalResultPath, resultPath);
  rowsCache = { mtimeMs: 0, rows: [], headers: [] };
  const loaded = loadRows(true);
  return { copied: true, rowCount: loaded.rows.length, lastModified: statSync(resultPath).mtime.toISOString() };
}

function pythonInvocation() {
  const configured = process.env.FUND_CRAWLER_PYTHON;
  if (configured) return { command: configured, prefix: [] };
  return process.platform === 'win32'
    ? { command: 'py', prefix: ['-3'] }
    : { command: 'python3', prefix: [] };
}

export function startCrawler({ mode = 'TT_STANDARD', limit = null, resume = true } = {}) {
  if (!Object.values(PYTHON_MODES).includes(mode)) throw new Error('fields must be TT_BASIC, TT_STANDARD, or TT_MS_FULL');
  if (limit !== null && (!Number.isInteger(limit) || limit < 1 || limit > MAX_ROWS)) throw new Error(`limit must be an integer between 1 and ${MAX_ROWS}`);
  if (activeJob?.state === 'running') {
    const error = new Error('已有爬取任务正在运行');
    error.code = 'CRAWLER_RUNNING';
    throw error;
  }
  const python = pythonInvocation();
  const script = path.join(crawlerDirectory, 'web_runner.py');
  const args = [...python.prefix, script, '--fields', mode];
  if (limit !== null) args.push('--limit', String(limit));
  if (resume) args.push('--resume');
  const job = {
    id: `crawl-${Date.now()}-${++jobCounter}`,
    state: 'running',
    mode,
    limit,
    resume,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    exitCode: null,
    error: null,
    logs: [],
  };
  activeJob = job;
  const child = spawn(python.command, args, { cwd: crawlerDirectory, windowsHide: true, env: { ...process.env, PYTHONUNBUFFERED: '1' } });
  const append = (chunk) => {
    String(chunk).split(/\r?\n/).map((line) => line.trim()).filter(Boolean).forEach((line) => job.logs.push(line));
    job.logs = job.logs.slice(-MAX_LOG_LINES);
  };
  child.stdout.on('data', append);
  child.stderr.on('data', append);
  child.once('error', (error) => {
    job.state = 'failed';
    job.error = error.message;
    job.finishedAt = new Date().toISOString();
  });
  child.once('close', (code) => {
    job.exitCode = code;
    job.state = code === 0 ? 'completed' : 'failed';
    job.finishedAt = new Date().toISOString();
    if (code !== 0 && !job.error) job.error = `crawler exited with code ${code}`;
    rowsCache = { mtimeMs: 0, rows: [], headers: [] };
  });
  return { ...job, logs: [] };
}

export function getCrawlerRows({ query = '', type = '', limit = 100, offset = 0 } = {}) {
  const loaded = loadRows();
  const normalizedQuery = String(query || '').trim().toLocaleLowerCase('zh-CN');
  const normalizedType = String(type || '').trim();
  const filtered = loaded.rows.filter((row) => {
    const matchesQuery = !normalizedQuery || `${dataValue(row, 'code')} ${dataValue(row, 'name')} ${dataValue(row, 'company')}`.toLocaleLowerCase('zh-CN').includes(normalizedQuery);
    const matchesType = !normalizedType || dataValue(row, 'type') === normalizedType;
    return matchesQuery && matchesType;
  });
  const safeLimit = Math.min(Math.max(Number(limit) || 100, 1), 500);
  const safeOffset = Math.max(Number(offset) || 0, 0);
  return {
    total: filtered.length,
    offset: safeOffset,
    limit: safeLimit,
    items: filtered.slice(safeOffset, safeOffset + safeLimit).map(normalizeRow),
    types: [...new Set(loaded.rows.map((row) => dataValue(row, 'type')).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh-CN')),
  };
}

export function getCrawlerCandidates(profile = 'both') {
  const rows = loadRows().rows;
  const bond = profile === 'equity' ? [] : bondCandidates(rows);
  const equity = profile === 'bond' ? [] : equityCandidates(rows);
  return {
    asOf: existsSync(resultPath) ? statSync(resultPath).mtime.toISOString() : null,
    totalRows: rows.length,
    bond,
    equity,
    rules: {
      bond: '债券型长债/中短债，经理≥5年，规模>20亿，排除定开/定期，三年夏普前40%，综合费率最低20只。',
      equity: '偏股/灵活/股票/平衡，经理≥5年，规模>10亿，销售服务费为0，排除定开/定期/持有/滚动，三年波动率≥10%，三年夏普前30%，综合费率最低20只。',
    },
  };
}

export function getCrawlerFundRecord(code) {
  const normalized = String(code || '').trim();
  const row = loadRows().rows.find((item) => dataValue(item, 'code') === normalized);
  return row ? normalizeRow(row) : null;
}

export { COLUMNS, PYTHON_MODES };
