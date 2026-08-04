import { clamp, mean, round, standardDeviation } from './math.js';

export const MARKET_REGIME_VERSION = 'market-regime-v1';

const LABELS = {
  up_low_vol: 'uptrend / low volatility',
  up_high_vol: 'uptrend / high volatility',
  range_bound: 'range bound',
  down_low_vol: 'downtrend / low volatility',
  down_high_vol: 'downtrend / high volatility',
  uncertain: 'uncertain',
  unavailable: 'unavailable',
};

function toPoint(item, index) {
  const value = Number(item?.nav ?? item?.value ?? item?.close ?? item?.price);
  const date = item?.date || item?.timestamp || null;
  return Number.isFinite(value) && value > 0 ? { index, date, value } : null;
}

function linearSlope(values) {
  if (values.length < 2) return null;
  const xMean = (values.length - 1) / 2;
  const yMean = mean(values);
  const denominator = values.reduce((sum, _value, index) => sum + (index - xMean) ** 2, 0);
  if (!denominator) return null;
  return values.reduce((sum, value, index) => sum + (index - xMean) * (value - yMean), 0) / denominator;
}

function maxDrawdown(values) {
  if (values.length < 2) return null;
  let peak = values[0];
  let drawdown = 0;
  for (const value of values) {
    peak = Math.max(peak, value);
    drawdown = Math.min(drawdown, value / peak - 1);
  }
  return drawdown;
}

export function classifyMarketRegime(history, {
  window = 60,
  minimumObservations = 20,
  highVolatility = 0.24,
  trendThreshold = 0.02,
  now = new Date().toISOString(),
} = {}) {
  const points = (Array.isArray(history) ? history : []).map(toPoint).filter(Boolean);
  const selected = points.slice(-Math.max(minimumObservations, Number(window) || 60));
  if (selected.length < minimumObservations) {
    return {
      status: 'unavailable',
      dataStatus: 'unavailable',
      regime: 'unavailable',
      label: LABELS.unavailable,
      confidence: 0,
      asOf: selected.at(-1)?.date || null,
      generatedAt: now,
      sampleSize: selected.length,
      features: null,
      method: 'log-linear-trend-plus-realized-volatility',
      version: MARKET_REGIME_VERSION,
      warnings: ['market-regime-insufficient-history'],
      limitations: ['at-least-20-valid-observations-required'],
    };
  }

  const returns = selected.slice(1).map((point, index) => point.value / selected[index].value - 1);
  const logValues = selected.map((point) => Math.log(point.value));
  const slope = linearSlope(logValues);
  const horizonReturn = selected.at(-1).value / selected[0].value - 1;
  const recentWindow = Math.min(20, selected.length - 1);
  const recentReturn = selected.at(-1).value / selected[selected.length - 1 - recentWindow].value - 1;
  const dailyVolatility = standardDeviation(returns);
  const annualizedVolatility = dailyVolatility === null ? null : dailyVolatility * Math.sqrt(252);
  const annualizedTrend = slope === null ? null : Math.exp(slope * 252) - 1;
  const drawdown = maxDrawdown(selected.map((point) => point.value));
  const trendMagnitude = Math.max(Math.abs(horizonReturn), Math.abs(recentReturn));
  const rising = horizonReturn >= trendThreshold && recentReturn > -trendThreshold / 2 && slope > 0;
  const falling = horizonReturn <= -trendThreshold && recentReturn < trendThreshold / 2 && slope < 0;
  const highVol = annualizedVolatility !== null && annualizedVolatility >= highVolatility;

  let regime = 'range_bound';
  if (rising) regime = highVol ? 'up_high_vol' : 'up_low_vol';
  else if (falling) regime = highVol ? 'down_high_vol' : 'down_low_vol';
  else if (trendMagnitude > trendThreshold * 2 && Math.sign(horizonReturn) !== Math.sign(recentReturn)) regime = 'uncertain';

  const trendEvidence = clamp(trendMagnitude / Math.max(trendThreshold * 3, 1e-9), 0, 1);
  const volatilityEvidence = annualizedVolatility === null
    ? 0
    : clamp(Math.abs(annualizedVolatility - highVolatility) / Math.max(highVolatility, 1e-9), 0, 1);
  const confidence = regime === 'uncertain'
    ? clamp(0.35 + volatilityEvidence * 0.15, 0, 0.55)
    : regime === 'range_bound'
      ? clamp(0.45 + (1 - trendEvidence) * 0.25, 0, 0.75)
      : clamp(0.5 + trendEvidence * 0.3 + volatilityEvidence * 0.1, 0, 0.9);

  return {
    status: regime === 'uncertain' ? 'partial' : 'ready',
    dataStatus: regime === 'uncertain' ? 'partial' : 'ready',
    regime,
    label: LABELS[regime],
    confidence: round(confidence),
    asOf: selected.at(-1)?.date || null,
    generatedAt: now,
    sampleSize: selected.length,
    features: {
      horizonReturn: round(horizonReturn),
      recentReturn: round(recentReturn),
      annualizedTrend: round(annualizedTrend),
      annualizedVolatility: round(annualizedVolatility),
      maximumDrawdown: round(drawdown),
      highVolatilityThreshold: highVolatility,
      trendThreshold,
    },
    method: 'log-linear-trend-plus-realized-volatility',
    version: MARKET_REGIME_VERSION,
    warnings: regime === 'uncertain' ? ['trend-horizons-disagree'] : [],
    limitations: ['regime-is-a-descriptive-state-classifier-not-a-return-forecast'],
  };
}

