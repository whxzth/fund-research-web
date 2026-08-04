import { Router } from 'express';
import { runBacktest } from '../analytics/backtest-v2.js';
import { computePortfolioRisk } from '../analytics/portfolioRisk.js';
import { getDataSourceHealth, getDefaultUniverse, getFundDetail, searchFunds } from '../data/eastmoney.js';
import { getSourceCatalog } from '../data/sourceRegistry.js';
import { getCrawlerCandidates, getCrawlerFundRecord, getCrawlerRows, getCrawlerStatus, startCrawler, syncOriginalResult } from '../integrations/fundCrawler.js';
import { AppError, asyncRoute, badRequest } from '../lib/errors.js';
import { analyzeFund } from '../services/analysis-v2.js';
import { generateDailyMonitor } from '../services/dailyMonitor.js';
import { getDailyMonitorReport, getMonitorSchedule, listDailyMonitorReports, saveMonitorSchedule, storeDailyMonitorReport } from '../services/monitorScheduleStore.js';
import { analyzePortfolioHoldings, normalizePortfolioInput } from '../services/portfolioAdvice.js';
import { dismissPortfolioReminder, exportPortfolioState, getAuditEvents, getDuePortfolioReminders, getForecastPerformance, getPortfolioState, importPortfolioState, listPortfolioBackups, recordForecastEvaluation, recordForecastPredictions, recordPortfolioTransaction, restorePortfolioBackup, savePortfolioState } from '../services/portfolioStore.js';

const CODE_PATTERN = /^\d{6}$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const RISK_PROFILES = new Set(['conservative', 'balanced', 'aggressive']);
const DEFAULT_HORIZONS = [5, 20, 60];
const MAX_SCREENER_CODES = 50;

function parseRefresh(value) {
  if (value === undefined || value === null || value === '' || value === '0' || value === 'false') return false;
  if (value === '1' || value === 'true') return true;
  throw badRequest('refresh must be 0, 1, false, or true');
}

function parseRisk(value) {
  const risk = value || 'balanced';
  if (!RISK_PROFILES.has(risk)) throw badRequest('risk must be conservative, balanced, or aggressive');
  return risk;
}

function parseCode(value, field = 'code') {
  const code = String(value || '').trim();
  if (!CODE_PATTERN.test(code)) throw badRequest(`${field} must contain exactly six digits`);
  return code;
}

function parseHorizonList(value) {
  if (value === undefined || value === null || value === '') return DEFAULT_HORIZONS;
  const values = String(value).split(/[,，;；\\s]+/).map((item) => Number(item)).filter((item) => Number.isFinite(item));
  const horizons = [...new Set(values.map((item) => Math.round(item)))].filter((item) => item >= 3 && item <= 252);
  if (!horizons.length || horizons.length > 6) throw badRequest('horizons must contain 3-252 trading days, up to six values');
  return horizons.sort((a, b) => a - b);
}

function parseCodeList(value) {
  const tokens = String(value || '').split(/[,，;；\s]+/).map((item) => item.trim()).filter(Boolean);
  if (!tokens.length) throw badRequest('codes must contain at least one six-digit fund code');
  const codes = [...new Set(tokens.map((item) => parseCode(item, 'codes')))];
  if (codes.length > MAX_SCREENER_CODES) throw badRequest(`codes may contain at most ${MAX_SCREENER_CODES} funds`);
  return codes;
}

function parseDate(value, field) {
  const parsed = new Date(`${value}T00:00:00Z`);
  if (!DATE_PATTERN.test(value || '') || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw badRequest(`${field} must use YYYY-MM-DD format`);
  }
  return value;
}

function numeric(value, fallback, { name, minimum = -Infinity, maximum = Infinity, integer = false } = {}) {
  const result = value === undefined || value === null || value === '' ? fallback : Number(value);
  if (!Number.isFinite(result) || result < minimum || result > maximum || (integer && !Number.isInteger(result))) {
    throw badRequest(`${name} must be ${integer ? 'an integer' : 'a number'} between ${minimum} and ${maximum}`);
  }
  return result;
}

async function mapLimit(values, limit, worker) {
  const results = new Array(values.length);
  let cursor = 0;
  async function consume() {
    while (cursor < values.length) {
      const index = cursor;
      cursor += 1;
      try {
        results[index] = { status: 'fulfilled', value: await worker(values[index]) };
      } catch (reason) {
        results[index] = { status: 'rejected', reason };
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, values.length) }, consume));
  return results;
}

function normalizeBacktestInput(body, history) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw badRequest('Request body must be a JSON object');
  const aliases = { signal: 'signal', trend: 'signal', dca: 'dca', ma_cross: 'ma_cross', moving_average: 'ma_cross' };
  const strategy = aliases[body.strategy || 'signal'];
  if (!strategy) throw badRequest('strategy must be signal, dca, or ma_cross');
  const defaultStartIndex = Math.max(0, history.length - 3 * 252);
  const startDate = parseDate(body.startDate || history[defaultStartIndex].date, 'startDate');
  const endDate = parseDate(body.endDate || history.at(-1).date, 'endDate');
  if (startDate >= endDate) throw badRequest('startDate must be before endDate');
  const buyThreshold = numeric(body.buyThreshold, 25, { name: 'buyThreshold', minimum: -100, maximum: 100 });
  const sellThreshold = numeric(body.sellThreshold, -25, { name: 'sellThreshold', minimum: -100, maximum: 100 });
  if (sellThreshold >= buyThreshold) throw badRequest('sellThreshold must be lower than buyThreshold');
  return {
    strategy,
    startDate,
    endDate,
    initialCash: numeric(body.initialCash, 100_000, { name: 'initialCash', minimum: 1_000, maximum: 100_000_000 }),
    recurringContribution: numeric(body.recurringContribution, 0, { name: 'recurringContribution', minimum: 0, maximum: 10_000_000 }),
    contributionDay: numeric(body.contributionDay, 1, { name: 'contributionDay', minimum: 1, maximum: 28, integer: true }),
    feeRate: numeric(body.feeRate, 0.001, { name: 'feeRate', minimum: 0, maximum: 0.05 }),
    tradeFraction: numeric(body.tradeFraction, 0.35, { name: 'tradeFraction', minimum: 0.05, maximum: 1 }),
    rebalanceDays: numeric(body.rebalanceDays, 20, { name: 'rebalanceDays', minimum: 1, maximum: 252, integer: true }),
    slippageRate: numeric(body.slippageRate, 0, { name: 'slippageRate', minimum: 0, maximum: 0.03 }),
    taxRate: numeric(body.taxRate, 0, { name: 'taxRate', minimum: 0, maximum: 0.03 }),
    maxPositionWeight: numeric(body.maxPositionWeight, 1, { name: 'maxPositionWeight', minimum: 0.05, maximum: 1 }),
    stopLoss: numeric(body.stopLoss, 0, { name: 'stopLoss', minimum: 0, maximum: 0.8 }),
    takeProfit: numeric(body.takeProfit, 0, { name: 'takeProfit', minimum: 0, maximum: 5 }),
    buyThreshold,
    sellThreshold,
  };
}

export function createApiRouter({ generateMonitor = generateDailyMonitor } = {}) {
  const router = Router();

  router.get('/data/sources', (request, response) => {
    response.json({ ok: true, data: getSourceCatalog() });
  });

  router.get('/data/health', (request, response) => {
    response.json({ ok: true, data: getDataSourceHealth() });
  });

  router.get('/health', (request, response) => {
    response.json({
      ok: true,
      data: {
        status: 'healthy',
        service: 'fund-research-web',
        time: new Date().toISOString(),
        uptimeSeconds: Math.floor(process.uptime()),
        dataSource: 'Eastmoney public web data over HTTPS',
      },
    });
  });

  router.get('/monitor/daily', asyncRoute(async (request, response) => {
    const report = await generateMonitor({ forceRefresh: parseRefresh(request.query.refresh) });
    try { storeDailyMonitorReport(report); } catch { /* report remains available when local history storage fails */ }
    response.set('Cache-Control', 'no-store');
    response.json({ ok: true, data: report });
  }));

  router.get('/monitor/schedule', (request, response) => {
    response.set('Cache-Control', 'no-store');
    response.json({ ok: true, data: getMonitorSchedule() });
  });

  router.put('/monitor/schedule', (request, response) => {
    response.set('Cache-Control', 'no-store');
    response.json({ ok: true, data: saveMonitorSchedule(request.body || {}) });
  });

  router.get('/monitor/history', (request, response) => {
    const limit = request.query.limit === undefined ? 14 : numeric(request.query.limit, 14, { name: 'limit', minimum: 1, maximum: 90, integer: true });
    response.set('Cache-Control', 'no-store');
    response.json({ ok: true, data: { reports: listDailyMonitorReports({ limit }) } });
  });

  router.get('/monitor/history/:date', (request, response) => {
    const date = parseDate(request.params.date, 'date');
    response.set('Cache-Control', 'no-store');
    response.json({ ok: true, data: getDailyMonitorReport(date) });
  });

  router.post('/monitor/portfolio', asyncRoute(async (request, response) => {
    const body = request.body && typeof request.body === 'object' ? request.body : {};
    const portfolio = normalizePortfolioInput(body);
    let marketContext = body.marketContext && typeof body.marketContext === 'object' ? body.marketContext : null;
    if (!marketContext) {
      try {
        marketContext = await generateDailyMonitor({ forceRefresh: false });
      } catch {
        marketContext = null;
      }
    }
    const advice = await analyzePortfolioHoldings(portfolio, { marketContext });
    response.json({ ok: true, data: advice });
  }));

  router.post('/portfolio/risk', asyncRoute(async (request, response) => {
    const body = request.body && typeof request.body === 'object' ? request.body : {};
    if (!Array.isArray(body.holdings) || !body.holdings.length) throw badRequest('holdings must contain at least one fund');
    if (body.holdings.length > 50) throw badRequest('holdings may contain at most 50 funds');
    const settled = await mapLimit(body.holdings, 4, (holding) => analyzeFund(parseCode(String(holding.code || ''), 'holding.code'), parseRisk(body.riskProfile), { includeHistory: false, horizons: [20, 60] }));
    const analyses = settled.map((item, index) => item.status === 'fulfilled' ? { code: String(body.holdings[index].code), ...item.value } : null).filter(Boolean);
    const data = computePortfolioRisk({ holdings: body.holdings, analyses, cash: body.cash, shocks: body.shocks });
    data.failedCodes = settled.map((item, index) => item.status === 'rejected' ? { code: String(body.holdings[index].code || ''), message: String(item.reason?.message || 'analysis unavailable').slice(0, 160) } : null).filter(Boolean);
    response.json({ ok: true, data });
  }));

  router.get('/portfolio/state', (request, response) => {
    const data = getPortfolioState();
    response.set('Cache-Control', 'no-store');
    response.set('ETag', '"' + String(data.revision || 0) + '"');
    response.json({ ok: true, data });
  });

  router.put('/portfolio/state', (request, response) => {
    const header = request.get('if-match');
    const expectedRevision = header && header !== '*'
      ? Number(String(header).replaceAll('"', '').trim())
      : undefined;
    const data = savePortfolioState(request.body || {}, { expectedRevision });
    response.set('Cache-Control', 'no-store');
    response.set('ETag', '"' + String(data.revision || 0) + '"');
    response.json({ ok: true, data });
  });

  router.get('/performance/forecasts', (request, response) => {
    response.json({ ok: true, data: getForecastPerformance({ code: request.query.code, horizon: request.query.horizon }) });
  });

  router.post('/performance/forecasts', (request, response) => {
    response.status(201).json({ ok: true, data: recordForecastEvaluation(request.body || {}) });
  });
  router.get('/portfolio/audit', (request, response) => {
    const limit = request.query.limit === undefined ? 100 : numeric(request.query.limit, 100, { name: 'limit', minimum: 1, maximum: 500, integer: true });
    response.json({ ok: true, data: { events: getAuditEvents({ limit }) } });
  });
  router.get('/portfolio/reminders/due', (request, response) => {
    const date = request.query.date ? parseDate(String(request.query.date), 'date') : undefined;
    response.json({ ok: true, data: { date: date || new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()), reminders: getDuePortfolioReminders({ date }) } });
  });

  router.post('/portfolio/reminders/:id/dismiss', (request, response) => {
    response.json({ ok: true, data: dismissPortfolioReminder(request.params.id) });
  });
  router.get('/portfolio/export', (request, response) => {
    response.set('Cache-Control', 'no-store');
    response.json({ ok: true, data: exportPortfolioState() });
  });

  router.get('/portfolio/backups', (request, response) => {
    response.set('Cache-Control', 'no-store');
    response.json({ ok: true, data: { backups: listPortfolioBackups() } });
  });

  router.post('/portfolio/backups/:id/restore', (request, response) => {
    response.set('Cache-Control', 'no-store');
    response.json({ ok: true, data: restorePortfolioBackup(request.params.id) });
  });

  router.post('/portfolio/import', (request, response) => {
    response.set('Cache-Control', 'no-store');
    response.json({ ok: true, data: importPortfolioState(request.body || {}) });
  });

  router.post('/portfolio/transactions', (request, response) => {
    response.json({ ok: true, data: recordPortfolioTransaction(request.body || {}) });
  });

  router.get('/crawler/status', (request, response) => {
    response.json({ ok: true, data: getCrawlerStatus() });
  });

  router.get('/crawler/results', (request, response) => {
    const limit = request.query.limit === undefined ? 100 : numeric(request.query.limit, 100, { name: 'limit', minimum: 1, maximum: 500, integer: true });
    const offset = request.query.offset === undefined ? 0 : numeric(request.query.offset, 0, { name: 'offset', minimum: 0, maximum: 1_000_000, integer: true });
    response.json({ ok: true, data: getCrawlerRows({ query: request.query.q, type: request.query.type, limit, offset }) });
  });

  router.get('/crawler/candidates', (request, response) => {
    const profile = String(request.query.profile || 'both');
    if (!['bond', 'equity', 'both'].includes(profile)) throw badRequest('profile must be bond, equity, or both');
    response.json({ ok: true, data: getCrawlerCandidates(profile) });
  });

  router.get('/crawler/funds/:code', (request, response) => {
    const code = parseCode(request.params.code);
    response.json({ ok: true, data: { item: getCrawlerFundRecord(code) } });
  });

  router.post('/crawler/sync', asyncRoute(async (request, response) => {
    response.json({ ok: true, data: syncOriginalResult() });
  }));

  router.post('/crawler/run', asyncRoute(async (request, response) => {
    const body = request.body && typeof request.body === 'object' && !Array.isArray(request.body) ? request.body : {};
    const mode = String(body.fields || body.mode || 'TT_STANDARD');
    const limit = body.limit === undefined || body.limit === null || body.limit === ''
      ? null
      : numeric(body.limit, null, { name: 'limit', minimum: 1, maximum: 23_529, integer: true });
    try {
      response.status(202).json({ ok: true, data: startCrawler({ mode, limit, resume: body.resume !== false }) });
    } catch (error) {
      if (error?.code === 'CRAWLER_RUNNING') throw new AppError(409, 'CRAWLER_RUNNING', error.message);
      throw badRequest(error?.message || 'Unable to start crawler');
    }
  }));
  router.get('/funds/search', asyncRoute(async (request, response) => {
    const query = String(request.query.q || '').trim();
    if (query.length > 50) throw badRequest('q must be no longer than 50 characters');
    const funds = query ? await searchFunds(query) : getDefaultUniverse();
    response.json({ ok: true, data: { query, funds, count: funds.length } });
  }));

  router.get('/funds/:code/analysis', asyncRoute(async (request, response) => {
    const benchmarkCode = request.query.benchmark ? parseCode(request.query.benchmark, 'benchmark') : null;
    const horizons = parseHorizonList(request.query.horizons);
    const analysis = await analyzeFund(parseCode(request.params.code), parseRisk(request.query.risk), { benchmarkCode, horizons });
    try {
      recordForecastPredictions({
        code: analysis.fund.code,
        signalDate: analysis.dataAsOf,
        forecasts: analysis.forecasts,
        history: analysis.history,
        modelVersion: analysis.methodologyVersion,
        dataVersion: analysis.dataVersion,
      });
    } catch {
      // Forecast recording is best effort and never blocks the research response.
    }
    response.json({ ok: true, data: analysis });
  }));
  router.get('/screener', asyncRoute(async (request, response) => {
    const risk = parseRisk(request.query.risk);
    const horizon = numeric(request.query.horizon, 20, { name: 'horizon', minimum: 3, maximum: 252, integer: true });
    let codes;
    if (request.query.codes) {
      codes = parseCodeList(request.query.codes);
    } else {
      codes = getDefaultUniverse().map((fund) => fund.code);
    }
    const settled = await mapLimit(codes, 4, (code) => analyzeFund(code, risk, {
      includeHistory: false,
      horizons: [...new Set([horizon, 20, 60])],
    }));
    const items = [];
    const failures = [];
    settled.forEach((result, index) => {
      if (result.status === 'fulfilled') {
        const analysis = result.value;
        items.push({
          fund: analysis.fund,
          dataAsOf: analysis.dataAsOf,
          score: analysis.score,
          signal: analysis.signal,
          plan: analysis.plan,
          metrics: analysis.metrics,
          forecast: analysis.forecastByHorizon[horizon],
        });
      } else {
        failures.push({ code: codes[index], codeName: result.reason?.code || 'ANALYSIS_FAILED', message: result.reason?.message || 'Analysis failed' });
      }
    });
    items.sort((a, b) => b.score - a.score);
    response.json({
      ok: true,
      data: {
        riskProfile: risk,
        horizon,
        generatedAt: new Date().toISOString(),
        universe: { requested: codes.length, analyzed: items.length, failed: failures.length },
        items,
        failures,
        disclaimer: '筛选分数仅用于缩小研究范围，不构成基金排名、评级或投资建议。',
      },
    });
  }));

  router.post('/backtest', asyncRoute(async (request, response) => {
    const detail = await getFundDetail(parseCode(request.body?.code));
    const input = normalizeBacktestInput(request.body, detail.history);
    let result;
    try {
      result = runBacktest(detail.history, input);
    } catch (error) {
      if (error instanceof RangeError || error instanceof TypeError) throw badRequest(error.message);
      throw error;
    }
    response.json({
      ok: true,
      data: { fund: detail.fund, dataAsOf: detail.history.at(-1).date, ...result },
    });
  }));

  return router;
}





