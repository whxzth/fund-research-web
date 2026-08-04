import { buildIndicatorSeries } from './indicators.js';
import { clamp, mean, quantile, round, standardDeviation, weightedQuantile } from './math.js';

const FEATURE_DEFINITIONS = Object.freeze([
  { key: 'momentum5', weight: 0.8, minimumScale: 0.002 },
  { key: 'momentum20', weight: 1.4, minimumScale: 0.004 },
  { key: 'momentum60', weight: 1.2, minimumScale: 0.008 },
  { key: 'maGap20', weight: 1.0, minimumScale: 0.003 },
  { key: 'rsi14', weight: 0.7, minimumScale: 0.03 },
  { key: 'volatility20', weight: 0.8, minimumScale: 0.01 },
  { key: 'drawdown60', weight: 0.9, minimumScale: 0.006 },
  { key: 'macdHistogram', weight: 0.8, minimumScale: 0.0001 },
]);
const MIN_ANALOGS = 6;

function momentum(values, index, days) {
  return index >= days && values[index - days] > 0 ? values[index] / values[index - days] - 1 : null;
}

export function buildFeatureRows(history) {
  const values = history.map((item) => item.nav);
  const indicators = buildIndicatorSeries(history);
  return indicators.map((indicator, index) => ({
    index,
    date: history[index].date,
    momentum5: momentum(values, index, 5),
    momentum20: momentum(values, index, 20),
    momentum60: momentum(values, index, 60),
    maGap20: indicator.sma20 ? indicator.nav / indicator.sma20 - 1 : null,
    rsi14: indicator.rsi14 === null ? null : (indicator.rsi14 - 50) / 50,
    volatility20: indicator.volatility20,
    drawdown60: indicator.drawdown60,
    macdHistogram: indicator.nav ? indicator.macdHistogram / indicator.nav : null,
  }));
}

function isCompleteFeature(row) {
  return FEATURE_DEFINITIONS.every(({ key }) => Number.isFinite(row[key]));
}

function chooseAnalogs(scored, horizon) {
  const desired = Math.min(30, Math.max(MIN_ANALOGS, Math.round(Math.sqrt(scored.length) * 2)));
  const separation = Math.max(5, horizon);
  const selected = [];
  for (const candidate of scored) {
    if (selected.every((item) => Math.abs(item.row.index - candidate.row.index) >= separation)) {
      selected.push(candidate);
      if (selected.length >= desired) break;
    }
  }
  return selected;
}

function effectiveSampleSize(weights) {
  const total = weights.reduce((sum, value) => sum + value, 0);
  if (!total) return 0;
  return 1 / weights.reduce((sum, value) => sum + (value / total) ** 2, 0);
}

function estimateAt(history, featureRows, horizon, targetIndex) {
  const target = featureRows[targetIndex];
  if (!target || !isCompleteFeature(target)) return null;
  const candidates = featureRows.filter((row) =>
    row.index >= 60
    && row.index + horizon <= targetIndex
    && isCompleteFeature(row));
  if (candidates.length < MIN_ANALOGS) return null;

  const scales = Object.fromEntries(FEATURE_DEFINITIONS.map(({ key, minimumScale }) => {
    const scale = standardDeviation(candidates.map((row) => row[key]));
    return [key, Math.max(Math.abs(scale || 0), minimumScale)];
  }));
  const weightSum = FEATURE_DEFINITIONS.reduce((sum, feature) => sum + feature.weight, 0);
  const scored = candidates.map((row) => {
    const squared = FEATURE_DEFINITIONS.reduce((sum, { key, weight }) => {
      const difference = (row[key] - target[key]) / scales[key];
      return sum + weight * difference ** 2;
    }, 0);
    return {
      row,
      distance: Math.sqrt(squared / weightSum),
      outcome: history[row.index + horizon].nav / history[row.index].nav - 1,
    };
  }).sort((left, right) => left.distance - right.distance);

  const selected = chooseAnalogs(scored, horizon);
  if (selected.length < MIN_ANALOGS) return null;
  const analogs = selected.map((item) => ({
    ...item,
    weight: Math.exp(-Math.min(item.distance, 8)) + 0.01,
  }));
  const totalWeight = analogs.reduce((sum, item) => sum + item.weight, 0);
  const expectedReturn = analogs.reduce((sum, item) => sum + item.outcome * item.weight, 0) / totalWeight;
  const rawDirectionProbability = analogs.reduce(
    (sum, item) => sum + (item.outcome > 0 ? item.weight : 0),
    0,
  ) / totalWeight;
  const outcomes = analogs.map(({ outcome, weight }) => ({ value: outcome, weight }));
  const medianDistance = weightedQuantile(analogs.map(({ distance, weight }) => ({ value: distance, weight })), 0.5);
  return {
    expectedReturn,
    rawDirectionProbability,
    intervalLow: weightedQuantile(outcomes, 0.1),
    intervalHigh: weightedQuantile(outcomes, 0.9),
    analogCount: analogs.length,
    effectiveAnalogCount: effectiveSampleSize(analogs.map((item) => item.weight)),
    candidateCount: candidates.length,
    medianDistance,
    target,
    analogs,
  };
}

function probabilityMetrics(evaluations) {
  if (!evaluations.length) {
    return { brierScore: null, logLoss: null, calibrationSamples: 0, calibrationObservedRate: null };
  }
  const brierScore = mean(evaluations.map(({ estimate, actual }) => (estimate.rawDirectionProbability - (actual > 0 ? 1 : 0)) ** 2));
  const logLoss = mean(evaluations.map(({ estimate, actual }) => {
    const probability = clamp(estimate.rawDirectionProbability, 0.001, 0.999);
    return actual > 0 ? -Math.log(probability) : -Math.log(1 - probability);
  }));
  return {
    brierScore,
    logLoss,
    calibrationSamples: evaluations.length,
    calibrationObservedRate: mean(evaluations.map(({ actual }) => actual > 0 ? 1 : 0)),
  };
}

function calibrateProbability(rawProbability, evaluations) {
  if (evaluations.length < 8) {
    return {
      rawProbability,
      calibratedProbability: rawProbability,
      samples: evaluations.length,
      effectiveSamples: evaluations.length,
      observedRate: null,
      method: 'insufficient_validation',
    };
  }
  const bandwidth = 0.16;
  const weighted = evaluations.map(({ estimate, actual }) => {
    const distance = estimate.rawDirectionProbability - rawProbability;
    const weight = Math.exp(-(distance ** 2) / (2 * bandwidth ** 2));
    return { weight, outcome: actual > 0 ? 1 : 0 };
  });
  const totalWeight = weighted.reduce((sum, item) => sum + item.weight, 0);
  const wins = weighted.reduce((sum, item) => sum + item.weight * item.outcome, 0);
  const observedRate = totalWeight ? wins / totalWeight : null;
  // Beta(1, 1) smoothing prevents a sparse local calibration set from returning 0% or 100%.
  const posterior = totalWeight ? (wins + 1) / (totalWeight + 2) : rawProbability;
  return {
    rawProbability,
    calibratedProbability: clamp(rawProbability * 0.35 + posterior * 0.65, 0.02, 0.98),
    samples: evaluations.length,
    effectiveSamples: effectiveSampleSize(weighted.map((item) => item.weight)),
    observedRate,
    method: 'kernel_smoothed_walk_forward',
  };
}

function validateForecast(history, featureRows, horizon) {
  const finalTarget = history.length - 1 - horizon;
  const firstTarget = Math.max(240, finalTarget - 504);
  if (finalTarget <= firstTarget) {
    return {
      samples: 0,
      directionalAccuracy: null,
      meanAbsoluteError: null,
      intervalCoverage: null,
      brierScore: null,
      logLoss: null,
      evaluations: [],
    };
  }
  const evaluations = [];
  for (let target = firstTarget; target <= finalTarget; target += horizon) {
    const estimate = estimateAt(history, featureRows, horizon, target);
    if (!estimate) continue;
    const actual = history[target + horizon].nav / history[target].nav - 1;
    evaluations.push({ estimate, actual });
  }
  const recent = evaluations.slice(-30);
  if (!recent.length) {
    return {
      samples: 0,
      directionalAccuracy: null,
      meanAbsoluteError: null,
      intervalCoverage: null,
      brierScore: null,
      logLoss: null,
      evaluations: [],
    };
  }
  return {
    samples: recent.length,
    directionalAccuracy: mean(recent.map(({ estimate, actual }) =>
      (estimate.rawDirectionProbability >= 0.5) === (actual > 0) ? 1 : 0)),
    meanAbsoluteError: mean(recent.map(({ estimate, actual }) => Math.abs(estimate.expectedReturn - actual))),
    intervalCoverage: mean(recent.map(({ estimate, actual }) =>
      actual >= estimate.intervalLow && actual <= estimate.intervalHigh ? 1 : 0)),
    ...probabilityMetrics(recent),
    evaluations: recent,
  };
}

function describeDrivers(target) {
  const momentumText = target.momentum20 > 0.02
    ? '近20日动量偏强'
    : target.momentum20 < -0.02 ? '近20日动量偏弱' : '近20日动量中性';
  const trendText = target.maGap20 > 0.01
    ? '分析价格位于20日均线上方'
    : target.maGap20 < -0.01 ? '分析价格位于20日均线下方' : '分析价格接近20日均线';
  const rsiText = target.rsi14 > 0.4 ? 'RSI显示短期偏热' : target.rsi14 < -0.4 ? 'RSI显示短期偏冷' : 'RSI处于中性区域';
  return [
    { factor: 'momentum20', value: target.momentum20, interpretation: momentumText },
    { factor: 'maGap20', value: target.maGap20, interpretation: trendText },
    { factor: 'rsi14', value: (target.rsi14 + 1) * 50, interpretation: rsiText },
    { factor: 'volatility20', value: target.volatility20, interpretation: `近20日年化波动率约${round(target.volatility20 * 100, 1)}%` },
  ];
}

function longHorizonForecast(history, horizon) {
  if (horizon < 120 || history.length < horizon * 2) return null;
  const returns = [];
  for (let end = horizon; end < history.length; end += 1) {
    const start = Number(history[end - horizon]?.nav);
    const finish = Number(history[end]?.nav);
    if (Number.isFinite(start) && start > 0 && Number.isFinite(finish) && finish > 0) returns.push(finish / start - 1);
  }
  if (returns.length < 12) return null;
  const recent = returns.slice(-Math.min(120, returns.length));
  const expectedReturn = clamp(mean(recent) ?? 0, -0.9, 3);
  const directionProbability = recent.filter((value) => value > 0).length / recent.length;
  const intervalLow = quantile(recent, 0.1);
  const intervalHigh = quantile(recent, 0.9);
  const confidence = clamp(0.2 + Math.min(0.45, recent.length / 200), 0.2, 0.65);
  return {
    horizon,
    status: 'ready',
    direction: directionProbability >= 0.58 ? 'up' : directionProbability <= 0.42 ? 'down' : 'sideways',
    directionLabel: directionProbability >= 0.58 ? '偏上行' : directionProbability <= 0.42 ? '偏下行' : '震荡',
    rawDirectionProbability: directionProbability,
    directionProbability,
    expectedReturn,
    interval: { low: intervalLow, high: intervalHigh, confidenceLevel: 0.8 },
    confidence,
    analogCount: recent.length,
    effectiveAnalogCount: recent.length,
    candidateCount: returns.length,
    drivers: [{ factor: 'rolling_return_distribution', value: expectedReturn, interpretation: `使用 ${recent.length} 个滚动 ${horizon} 日收益样本` }],
    calibration: { rawProbability: directionProbability, calibratedProbability: directionProbability, observedRate: directionProbability, effectiveSamples: recent.length },
    validation: { samples: recent.length, directionalAccuracy: directionProbability, meanAbsoluteError: null, intervalCoverage: null, brierScore: null, logLoss: null },
    methodology: 'rolling-horizon-return-distribution-baseline',
    warning: '长期基线不使用短期类比信号，需结合资产配置、费用和个人期限再次确认。',
  };
}
function forecastConfidence(estimate, validation, calibration) {
  const similarity = Math.exp(-Math.max(0, estimate.medianDistance - 0.45));
  const sampleScore = clamp(estimate.effectiveAnalogCount / 18, 0, 1);
  const validationCountScore = clamp(validation.samples / 20, 0, 1);
  const directionSkill = validation.directionalAccuracy === null ? 0 : clamp((validation.directionalAccuracy - 0.5) * 2, 0, 1);
  const calibrationSkill = validation.brierScore === null ? 0 : clamp(1 - validation.brierScore / 0.25, 0, 1);
  const confidence = 0.08 + similarity * 0.2 + sampleScore * 0.18 + validationCountScore * 0.16 + directionSkill * 0.2 + calibrationSkill * 0.18;
  const sparseCap = calibration.effectiveSamples < 8 ? 0.42 : calibration.effectiveSamples < 12 ? 0.55 : 0.78;
  return clamp(confidence, 0.08, sparseCap);
}

export function forecastHorizon(history, featureRows, horizon) {
  const estimate = estimateAt(history, featureRows, horizon, history.length - 1);
  if (!estimate) {
    const longBaseline = longHorizonForecast(history, horizon);
    if (longBaseline) return longBaseline;
    return {
      horizon,
      status: 'insufficient_data',
      message: `至少需要足够的非重叠历史状态，才能形成 ${horizon} 日类比样本。`,
    };
  }
  const validation = validateForecast(history, featureRows, horizon);
  const calibration = calibrateProbability(estimate.rawDirectionProbability, validation.evaluations);
  const confidence = forecastConfidence(estimate, validation, calibration);
  const directionProbability = calibration.calibratedProbability;
  const direction = directionProbability >= 0.58
    ? 'up'
    : directionProbability <= 0.42 ? 'down' : 'sideways';
  const { evaluations: _evaluations, ...publicValidation } = validation;
  return {
    horizon,
    status: 'ready',
    direction,
    directionLabel: direction === 'up' ? '偏上涨' : direction === 'down' ? '偏下跌' : '震荡',
    rawDirectionProbability: estimate.rawDirectionProbability,
    directionProbability,
    expectedReturn: estimate.expectedReturn,
    interval: { low: estimate.intervalLow, high: estimate.intervalHigh, confidenceLevel: 0.8 },
    confidence,
    analogCount: estimate.analogCount,
    effectiveAnalogCount: estimate.effectiveAnalogCount,
    candidateCount: estimate.candidateCount,
    drivers: describeDrivers(estimate.target),
    calibration,
    validation: publicValidation,
    methodology: '历史状态类比：使用非重叠样本匹配动量、趋势、RSI、波动率、回撤和 MACD；概率经滚动历史样本平滑校准，区间为加权 10% 至 90% 分位。',
  };
}

export function buildForecasts(history, horizons = [5, 20, 60]) {
  const featureRows = buildFeatureRows(history);
  return horizons.map((horizon) => forecastHorizon(history, featureRows, horizon));
}