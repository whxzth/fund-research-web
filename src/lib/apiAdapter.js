import {
  fetchDailyMonitor as fetchDailyMonitorRaw,
  fetchMonitorPortfolioAdvice as fetchMonitorPortfolioAdviceRaw,
  fetchCrawlerCandidates as fetchCrawlerCandidatesRaw,
  fetchCrawlerFund as fetchCrawlerFundRaw,
  fetchCrawlerResults as fetchCrawlerResultsRaw,
  fetchCrawlerStatus as fetchCrawlerStatusRaw,
  startCrawler as startCrawlerRaw,
  syncCrawlerResult as syncCrawlerResultRaw,
  fetchFundAnalysis as fetchFundAnalysisRaw,
  fetchScreener as fetchScreenerRaw,
  formatApiError,
  runBacktest as runBacktestRaw,
  searchFunds as searchFundsRaw,
} from './apiClient.js';
import { finiteNumber, percentFromRatio } from './numeric.js';

function finite(value) {
  return finiteNumber(value);
}

function percent(value) {
  return percentFromRatio(value);
}

function confidenceLabel(value) {
  const number = finite(value);
  if (number === null) return '样本不足';
  if (number >= 0.7) return '高置信';
  if (number >= 0.45) return '中置信';
  return '低置信';
}

function signalTone(action) {
  if (action === 'buy' || action === 'accumulate') return 'positive';
  if (action === 'sell' || action === 'reduce') return 'negative';
  return 'warning';
}

function signalSummary(action) {
  const summaries = {
    buy: '趋势与经校准概率偏积极',
    accumulate: '具备分批观察条件',
    hold: '信号中性，保持观察',
    reduce: '风险上升，控制仓位',
    sell: '趋势偏弱，关注退出风险',
  };
  return summaries[action] || '保持观察';
}

function riskLevel(metrics) {
  const volatility = finite(metrics?.risk?.annualizedVolatility);
  if (volatility === null) return 'medium';
  if (volatility < 0.16) return 'low';
  if (volatility > 0.3) return 'high';
  return 'medium';
}

function normalizeSignal(signal = {}) {
  return {
    ...signal,
    tone: signalTone(signal.action),
    actionCode: signal.action,
    action: signalSummary(signal.action),
    confidenceValue: finite(signal.confidence),
    confidence: finite(signal.confidence) === null
      ? null
      : `${Math.round(Number(signal.confidence) * 100)}%`,
    cautions: Array.isArray(signal.cautions) ? signal.cautions : [],
  };
}

function normalizeValidation(validation = {}) {
  return {
    ...validation,
    directionalAccuracy: percent(validation.directionalAccuracy),
    meanAbsoluteError: percent(validation.meanAbsoluteError),
    intervalCoverage: percent(validation.intervalCoverage),
    brierScore: finite(validation.brierScore),
    logLoss: finite(validation.logLoss),
  };
}

function normalizeForecast(forecast = {}) {
  const interval = forecast.interval || {};
  const calibration = forecast.calibration || {};
  return {
    ...forecast,
    probabilityUp: percent(forecast.directionProbability),
    rawProbabilityUp: percent(forecast.rawDirectionProbability),
    expectedReturn: percent(forecast.expectedReturn),
    rangeLow: percent(interval.low),
    rangeHigh: percent(interval.high),
    confidenceValue: finite(forecast.confidence),
    confidence: confidenceLabel(forecast.confidence),
    validation: normalizeValidation(forecast.validation),
    calibration: {
      ...calibration,
      rawProbability: percent(calibration.rawProbability),
      calibratedProbability: percent(calibration.calibratedProbability),
      observedRate: percent(calibration.observedRate),
      effectiveSamples: finite(calibration.effectiveSamples),
    },
  };
}

function normalizeMetrics(metrics = {}) {
  return {
    ...metrics,
    latestNav: finite(metrics.latestNav),
    return1d: percent(metrics.returns?.days1),
    return1m: percent(metrics.returns?.days20),
    return3m: percent(metrics.returns?.days60),
    return1y: percent(metrics.returns?.days252),
    annualizedReturn: percent(metrics.returns?.annualized),
    recent3YearAnnualized: percent(metrics.returns?.recent3YearAnnualized),
    maxDrawdown: percent(metrics.risk?.maximumDrawdown),
    currentDrawdown: percent(metrics.risk?.currentDrawdown),
    volatility: percent(metrics.risk?.annualizedVolatility),
    valueAtRisk95: percent(metrics.risk?.valueAtRisk95),
    conditionalValueAtRisk95: percent(metrics.risk?.conditionalValueAtRisk95),
    worstDailyReturn: percent(metrics.risk?.worstDailyReturn),
    sharpe: finite(metrics.ratios?.sharpe),
    sortino: finite(metrics.ratios?.sortino),
  };
}

function normalizeFund(fund = {}, analysis = {}) {
  const metrics = analysis.metrics || {};
  const instrumentType = fund.instrumentType || 'fund';
  return {
    ...fund,
    type: fund.type || fund.category || '公募基金',
    instrumentType,
    latestNav: finite(fund.latestNav ?? metrics.latestNav),
    navDate: fund.navDate || analysis.dataAsOf || analysis.asOf || null,
    riskLevel: fund.officialRiskLevel || fund.riskLevel || riskLevel(metrics),
    navLabel: instrumentType === 'etf' ? '最新收盘价' : '最新单位净值',
  };
}

function normalizeBenchmark(benchmark = {}) {
  return {
    ...benchmark,
    fundReturn: percent(benchmark.fundReturn),
    benchmarkReturn: percent(benchmark.benchmarkReturn),
    excessReturn: percent(benchmark.excessReturn),
    beta: finite(benchmark.beta),
    correlation: finite(benchmark.correlation),
    trackingError: percent(benchmark.trackingError),
    informationRatio: finite(benchmark.informationRatio),
  };
}

function normalizeAnalysis(analysis) {
  const metrics = normalizeMetrics(analysis?.metrics);
  const fund = normalizeFund(analysis?.fund, analysis);
  const forecasts = (analysis?.forecasts || []).map(normalizeForecast);
  const latestPoint = analysis?.history?.at(-1) || {};
  const latestUnitNav = finite(latestPoint.unitNav ?? analysis?.fund?.latestUnitNav);
  const latestAnalysisNav = finite(latestPoint.nav ?? analysis?.fund?.latestAnalysisNav ?? metrics.latestNav);
  const rawIndicators = analysis?.indicators || {};
  const trend = rawIndicators.aboveSma20 && rawIndicators.aboveSma60
    ? '多头'
    : !rawIndicators.aboveSma20 && !rawIndicators.aboveSma60 ? '偏弱' : '震荡';
  const indicators = {
    ...rawIndicators,
    rsi: rawIndicators.rsi14,
    trend,
  };
  const signal = {
    ...normalizeSignal(analysis?.signal),
    watchLevel: rawIndicators.sma20,
    riskLevel: rawIndicators.sma60,
  };
  const isEtf = fund.instrumentType === 'etf';
  const series = Array.isArray(analysis?.series)
    ? analysis.series
    : Array.isArray(analysis?.history) ? analysis.history : [];
  return {
    ...analysis,
    asOf: analysis?.dataAsOf || analysis?.asOf,
    fund: {
      ...fund,
      latestNav: isEtf ? latestAnalysisNav : latestUnitNav ?? latestAnalysisNav,
      latestUnitNav,
      latestAnalysisNav,
      dailyReturn: metrics.return1d,
    },
    metrics,
    indicators,
    series: series.map((point) => ({
      ...point,
      ma20: finite(point?.ma20 ?? point?.sma20),
      ma60: finite(point?.ma60 ?? point?.sma60),
    })),
    forecasts,
    forecastByHorizon: Object.fromEntries(forecasts.map((item) => [item.horizon, item])),
    signal,
    dataStatus: analysis?.dataStatus || null,
    metadata: analysis?.metadata || {},
    benchmark: normalizeBenchmark(analysis?.benchmark),
  };
}

export async function fetchScreener(options = {}) {
  const payload = await fetchScreenerRaw(options);
  const items = (payload?.items || []).map((item) => {
    const metrics = normalizeMetrics(item.metrics);
    const fund = normalizeFund(item.fund, { metrics: item.metrics, dataAsOf: item.dataAsOf });
    return {
      ...fund,
      score: item.score,
      navDate: item.dataAsOf,
      latestNav: metrics.latestNav,
      return1m: metrics.return1m,
      return1y: metrics.return1y,
      maxDrawdown: metrics.maxDrawdown,
      volatility: metrics.volatility,
      sharpe: metrics.sharpe,
      forecast: normalizeForecast(item.forecast),
      signal: normalizeSignal(item.signal),
      plan: item.plan || null,
    };
  });
  const dates = items.map((item) => item.navDate).filter(Boolean).sort();
  return {
    ...payload,
    items,
    asOf: dates.at(-1) || null,
  };
}

export async function searchFunds(query, options = {}) {
  const payload = await searchFundsRaw(query, options);
  const funds = payload?.funds || payload?.items || [];
  return {
    ...payload,
    items: funds.map((fund) => ({
      ...fund,
      type: fund.type || fund.category || '公募基金',
    })),
  };
}

export async function fetchFundAnalysis(code, options = {}) {
  return normalizeAnalysis(await fetchFundAnalysisRaw(code, options));
}

export async function runBacktest(config, options = {}) {
  const strategyConfig = typeof config.strategy === 'object' ? config.strategy : { type: config.strategy };
  const strategyAliases = {
    maCross: 'ma_cross',
    ma_cross: 'ma_cross',
    signal: 'signal',
    dca: 'dca',
  };
  const payload = await runBacktestRaw({
    ...config,
    strategy: strategyAliases[strategyConfig?.type] || 'signal',
    contributionDay: strategyConfig?.dayOfMonth || config.contributionDay || 1,
  }, options);
  const performance = payload?.performance || {};
  return {
    ...payload,
    metrics: {
      finalValue: performance.finalValue,
      totalReturn: percent(performance.timeWeightedReturn),
      xirr: percent(performance.moneyWeightedReturn),
      annualizedReturn: percent(performance.annualizedTimeWeightedReturn),
      maxDrawdown: percent(performance.maximumDrawdown),
      sharpe: performance.sharpe,
      totalFees: performance.totalFees,
      totalSlippage: performance.totalSlippage,
      totalTaxes: performance.totalTaxes,
      tradeCount: performance.tradeCount,
    },
    equityCurve: (payload?.equityCurve || []).map((point) => ({
      ...point,
      equity: point.portfolioValue,
    })),
    trades: (payload?.trades || []).map((trade) => ({
      ...trade,
      date: trade.executionDate,
      amount: trade.grossAmount,
      signal: finite(trade.signalScore) === null ? trade.executionRule : `信号分 ${Number(trade.signalScore).toFixed(1)}`,
    })),
  };
}

export { formatApiError };

export async function fetchDailyMonitor(options = {}) {
  return fetchDailyMonitorRaw(options);
}

export async function fetchMonitorPortfolioAdvice(options = {}) {
  return fetchMonitorPortfolioAdviceRaw(options);
}

export async function fetchCrawlerStatus(options = {}) {
  return fetchCrawlerStatusRaw(options);
}

export async function fetchCrawlerResults(options = {}) {
  return fetchCrawlerResultsRaw(options);
}

export async function fetchCrawlerCandidates(profile = 'both', options = {}) {
  return fetchCrawlerCandidatesRaw(profile, options);
}

export async function fetchCrawlerFund(code, options = {}) {
  return fetchCrawlerFundRaw(code, options);
}
export async function syncCrawlerResult(options = {}) {
  return syncCrawlerResultRaw(options);
}

export async function startCrawler(options = {}) {
  return startCrawlerRaw(options);
}