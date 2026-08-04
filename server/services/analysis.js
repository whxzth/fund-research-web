import { buildForecasts } from '../analytics/forecast.js';
import { buildIndicatorSeries, currentIndicators } from '../analytics/indicators.js';
import { calculateMetrics, scoreFund } from '../analytics/metrics.js';
import { createSignal } from '../analytics/signal.js';
import { buildInvestmentPlan } from '../analytics/plan.js';
import { getFundDetail, getMarketPriceHistory } from '../data/eastmoney.js';
import { mean, standardDeviation, toPublicNumbers } from '../analytics/math.js';
import { calculateProfessionalMetrics } from '../analytics/professionalMetrics.js';
import { classifyMarketRegime } from '../analytics/marketRegime.js';
import { governForecastSignals } from '../analytics/signalGovernance.js';
import { buildResearchTrace, MODEL_VERSION } from '../lib/researchContract.js';

function downsample(history, maximum = 900) {
  if (history.length <= maximum) return history;
  const step = (history.length - 1) / (maximum - 1);
  const selected = [];
  for (let index = 0; index < maximum; index += 1) selected.push(history[Math.round(index * step)]);
  return selected;
}

function ageInDays(date) {
  const timestamp = new Date(`${date}T00:00:00Z`).getTime();
  if (!Number.isFinite(timestamp)) return null;
  return Math.max(0, Math.floor((Date.now() - timestamp) / 86_400_000));
}

function buildBenchmarkComparison(history, benchmark, code) {
  if (!benchmark?.history?.length) return { status: 'unavailable', message: '比较基准数据不可用。' };
  if (benchmark.code === code) return { status: 'unavailable', message: '比较基准与当前标的相同。' };
  const benchmarkByDate = new Map(benchmark.history.map((item) => [item.date, item.nav]));
  const aligned = history.map((item) => ({ date: item.date, fundNav: item.nav, benchmarkNav: benchmarkByDate.get(item.date) }))
    .filter((item) => Number.isFinite(item.benchmarkNav));
  if (aligned.length < 60) return { status: 'unavailable', message: '与代理基准重叠的有效交易日不足。' };
  const fundReturn = aligned.at(-1).fundNav / aligned[0].fundNav - 1;
  const benchmarkReturn = aligned.at(-1).benchmarkNav / aligned[0].benchmarkNav - 1;
  const pairs = aligned.slice(1).map((item, index) => ({
    fund: item.fundNav / aligned[index].fundNav - 1,
    benchmark: item.benchmarkNav / aligned[index].benchmarkNav - 1,
  }));
  const fundAverage = mean(pairs.map((item) => item.fund)) || 0;
  const benchmarkAverage = mean(pairs.map((item) => item.benchmark)) || 0;
  const covariance = pairs.length > 1
    ? pairs.reduce((sum, item) => sum + (item.fund - fundAverage) * (item.benchmark - benchmarkAverage), 0) / (pairs.length - 1)
    : null;
  const benchmarkVariance = standardDeviation(pairs.map((item) => item.benchmark)) || 0;
  const fundDeviation = standardDeviation(pairs.map((item) => item.fund)) || 0;
  const beta = benchmarkVariance > 0 ? covariance / (benchmarkVariance ** 2) : null;
  const correlation = benchmarkVariance > 0 && fundDeviation > 0 ? covariance / (benchmarkVariance * fundDeviation) : null;
  const activeReturns = pairs.map((item) => item.fund - item.benchmark);
  const trackingError = (standardDeviation(activeReturns) || 0) * Math.sqrt(252);
  const informationRatio = trackingError > 0 ? (mean(activeReturns) || 0) * 252 / trackingError : null;
  return {
    status: 'ready',
    proxy: true,
    code: benchmark.code,
    name: benchmark.name || benchmark.code,
    alignedObservations: aligned.length,
    startDate: aligned[0].date,
    endDate: aligned.at(-1).date,
    fundReturn,
    benchmarkReturn,
    excessReturn: fundReturn - benchmarkReturn,
    beta,
    correlation,
    trackingError,
    informationRatio,
    disclaimer: '该比较基准为用户选择的市场代理，不是基金合同约定的官方业绩比较基准。',
  };
}

function describeBasis(navBasis) {
  const labels = {
    accumulated_nav: '累计净值（复权收益口径）',
    unit_nav: '单位净值（累计净值不完整）',
    market_close_price: 'ETF 后复权日线收盘价',
    fund_nav_fallback: 'ETF 基金净值（市场价格不可用）',
  };
  return labels[navBasis] || '未知数据口径';
}

export async function analyzeFund(code, riskProfile = 'balanced', {
  includeHistory = true,
  horizons = [5, 20, 60],
  benchmarkCode = null,
} = {}) {
  const detail = await getFundDetail(code);
  let benchmark = null;
  if (benchmarkCode && benchmarkCode !== code) {
    try {
      const market = await getMarketPriceHistory(benchmarkCode);
      benchmark = { code: benchmarkCode, name: market.name, history: market.history };
    } catch {
      benchmark = null;
    }
  }
  const metrics = calculateMetrics(detail.history);
  const indicators = currentIndicators(detail.history);
  const indicatorSeries = includeHistory ? buildIndicatorSeries(detail.history) : null;
  const forecasts = buildForecasts(detail.history, horizons);
  const dataStatus = {
    asOf: detail.history.at(-1).date,
    fetchedAt: detail.fetchedAt,
    dataVersion: `${code}:${detail.history.at(-1).date}:${detail.history.length}:${detail.navBasis}`,
    sourcePolicy: { licensed: Boolean(detail.source?.licensed), redundancy: 'single-public-source', cacheMinutes: 30 },
    ageCalendarDays: ageInDays(detail.history.at(-1).date),
    stale: ageInDays(detail.history.at(-1).date) > 4,
    source: detail.source,
    basis: detail.navBasis,
    basisLabel: describeBasis(detail.navBasis),
    instrumentType: detail.fund.instrumentType,
    quality: detail.dataQuality,
  };
  dataStatus.status = dataStatus.stale ? 'stale' : 'ready';
  dataStatus.completeness = detail.dataQuality?.completeness ?? detail.dataQuality?.coverage ?? (detail.dataQuality?.status === 'partial' ? 0.65 : 1);
  const generatedAt = new Date().toISOString();
  const professional = calculateProfessionalMetrics({
    portfolioHistory: detail.history,
    benchmarkHistory: benchmark?.history,
    riskFreeRate: detail.metadata?.riskFreeRate,
    rollingWindows: [20, 60, 120, 252],
    asOf: detail.history.at(-1).date,
  });
  const marketRegime = classifyMarketRegime(detail.history, { now: generatedAt });
  const governedSignals = governForecastSignals({
    code: detail.fund.code,
    forecasts,
    dataStatus,
    now: generatedAt,
  });
  const signal = createSignal({ metrics, indicators, forecasts, riskProfile, dataStatus });
  const plan = buildInvestmentPlan({ fund: detail.fund, metrics, indicators, forecasts, signal, riskProfile, dataStatus });
  const scoringForecast = forecasts.find((item) => item.horizon === 20 && item.status === 'ready')
    || forecasts.find((item) => item.status === 'ready');
  const visibleHistory = includeHistory ? downsample(detail.history) : [];
  const visibleIndicators = includeHistory ? downsample(indicatorSeries) : [];
  const latest = detail.history.at(-1);
  const result = {
    fund: {
      ...detail.fund,
      latestUnitNav: latest.unitNav,
      latestAnalysisNav: latest.nav,
      latestClose: latest.close,
    },
    dataAsOf: detail.history.at(-1).date,
    fetchedAt: detail.fetchedAt,
    dataVersion: `${code}:${detail.history.at(-1).date}:${detail.history.length}:${detail.navBasis}`,
    riskProfile,
    metrics,
    indicators,
    forecasts,
    forecastByHorizon: Object.fromEntries(forecasts.map((forecast) => [forecast.horizon, forecast])),
    signal,
    plan,
    score: scoreFund(metrics, scoringForecast, riskProfile),
    dataStatus,
    metadata: detail.metadata,
    benchmark: benchmarkCode && benchmarkCode === code
      ? { status: 'unavailable', message: '比较基准与当前标的相同。' }
      : buildBenchmarkComparison(detail.history, benchmark, code),
    methodologyVersion: MODEL_VERSION,
    professionalMetrics: professional,
    marketRegime,
    governedSignals,
    trace: buildResearchTrace({
      asOf: detail.history.at(-1).date,
      generatedAt,
      dataStatus: professional.status === 'unavailable' ? 'unavailable' : professional.status === 'partial' || marketRegime.status === 'partial' ? 'partial' : dataStatus.status,
      sourceRefs: [detail.source, benchmark ? { id: benchmark.code, name: benchmark.name, asOf: benchmark.history.at(-1)?.date } : null].filter(Boolean),
      warnings: [...(professional.warnings || []), ...(marketRegime.warnings || []), ...(governedSignals.warnings || [])],
      limitations: [...(professional.limitations || []), ...(marketRegime.limitations || []), ...(governedSignals.limitations || [])],
      statuses: { professional: professional.status, regime: marketRegime.status, signals: governedSignals.status },
    }),
    ...(includeHistory ? {
      history: visibleHistory.map(({ date, nav, unitNav, accumulatedNav, dailyChange, providerDailyChange, distribution, close, volume }) => ({
        date,
        nav,
        unitNav,
        accumulatedNav,
        dailyChange,
        providerDailyChange,
        distribution,
        close,
        volume,
      })),
      series: visibleIndicators.map(({ date, nav, sma20, sma60, rsi14, macdHistogram, volatility20, drawdown60 }) => ({
        date,
        nav,
        sma20,
        sma60,
        rsi14,
        macdHistogram,
        volatility20,
        drawdown60,
      })),
      historyObservationCount: detail.history.length,
    } : {}),
  };
  return toPublicNumbers(result);
}
