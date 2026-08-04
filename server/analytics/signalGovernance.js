import { clamp, round } from './math.js';
import { buildResearchTrace, mergeDataStatus } from '../lib/researchContract.js';

export const SIGNAL_GOVERNANCE_VERSION = 'conditional-signal-v2';

export const SIGNAL_HORIZONS = [
  { horizon: 5, key: 'ultraShort', label: 'ultra-short' },
  { horizon: 20, key: 'short', label: 'short' },
  { horizon: 60, key: 'medium', label: 'medium' },
  { horizon: 252, key: 'long', label: 'long' },
];

function finite(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function unique(values) {
  return [...new Set(values.filter(Boolean))];
}

function normalizeProbability(value) {
  const number = finite(value);
  if (number === null) return null;
  return clamp(number > 1 ? number / 100 : number, 0, 1);
}

function deriveCompleteness(dataStatus) {
  const explicit = normalizeProbability(dataStatus?.completeness ?? dataStatus?.quality?.completeness ?? dataStatus?.quality?.coverage);
  if (explicit !== null) return explicit;
  if (dataStatus?.status === 'unavailable') return 0;
  if (dataStatus?.stale) return 0.45;
  if (dataStatus?.status === 'partial' || dataStatus?.quality?.status === 'partial') return 0.65;
  return dataStatus ? 1 : 0.5;
}

function resolveDisagreement(forecast) {
  const probabilities = (forecast?.modelProbabilities || forecast?.ensembleProbabilities || [])
    .map(normalizeProbability)
    .filter((value) => value !== null);
  if (probabilities.length < 2) {
    const explicit = normalizeProbability(forecast?.modelDisagreement);
    return { value: explicit, spread: explicit, sampleSize: probabilities.length, status: explicit === null ? 'unavailable' : 'ready' };
  }
  const spread = Math.max(...probabilities) - Math.min(...probabilities);
  return { value: round(spread), spread: round(spread), sampleSize: probabilities.length, status: 'ready' };
}

function daysBetween(left, right) {
  const start = new Date(left).getTime();
  const end = new Date(right).getTime();
  return Number.isFinite(start) && Number.isFinite(end) ? Math.floor((end - start) / 86_400_000) : null;
}

function previousDuplicate(previousSignals, code, horizon, action, generatedAt, cooldownDays) {
  return (Array.isArray(previousSignals) ? previousSignals : []).find((item) => {
    if (String(item.code || '') !== String(code || '') || Number(item.horizon) !== Number(horizon) || item.action !== action) return false;
    const age = daysBetween(item.generatedAt || item.createdAt, generatedAt);
    return age !== null && age >= 0 && age < cooldownDays;
  }) || null;
}

function actionFromForecast(probability, expectedReturn) {
  if (probability === null || expectedReturn === null) return 'wait';
  if (probability >= 0.64 && expectedReturn > 0) return 'accumulate';
  if (probability <= 0.36 && expectedReturn < 0) return 'reduce';
  return 'hold';
}

function riskExceeded(portfolioRisk, limits) {
  if (!portfolioRisk) return { exceeded: false, reasons: [] };
  const reasons = [];
  const hhi = finite(portfolioRisk?.concentration?.hhi ?? portfolioRisk?.holdingsDisclosure?.hiddenConcentration?.top1Weight);
  const volatility = finite(portfolioRisk?.annualizedVolatility ?? portfolioRisk?.contributions?.portfolioVolatility);
  const drawdown = finite(portfolioRisk?.maxObservedDrawdown ?? portfolioRisk?.risk?.maximumDrawdown);
  if (hhi !== null && hhi > limits.maxConcentration) reasons.push('portfolio-concentration-limit');
  if (volatility !== null && volatility > limits.maxVolatility) reasons.push('portfolio-volatility-limit');
  if (drawdown !== null && drawdown < -limits.maxDrawdown) reasons.push('portfolio-drawdown-limit');
  if (portfolioRisk?.riskExceeded === true) reasons.push('portfolio-risk-explicitly-exceeded');
  return { exceeded: reasons.length > 0, reasons };
}

function buildSignal({
  code,
  descriptor,
  forecast,
  dataStatus,
  portfolioRisk,
  previousSignals,
  generatedAt,
  cooldownDays,
  limits,
}) {
  if (!forecast || forecast.status === 'unavailable') {
    return {
      code,
      ...descriptor,
      status: 'unavailable',
      dataStatus: 'unavailable',
      action: 'wait',
      eventProbability: null,
      confidence: null,
      dataCompleteness: deriveCompleteness(dataStatus),
      modelDisagreement: { value: null, status: 'unavailable', sampleSize: 0 },
      trigger: null,
      invalidation: 'forecast-data-becomes-available',
      reasonCodes: ['forecast-unavailable'],
      generatedAt,
    };
  }
  const probability = normalizeProbability(forecast.directionProbability ?? forecast.probabilityUp ?? forecast.eventProbability);
  const confidence = normalizeProbability(forecast.confidence);
  const expectedReturn = finite(forecast.expectedReturn);
  const completeness = deriveCompleteness(dataStatus);
  const disagreement = resolveDisagreement(forecast);
  const risk = riskExceeded(portfolioRisk, limits);
  const reasonCodes = [];
  let action = actionFromForecast(probability, expectedReturn);
  let status = 'ready';

  if (dataStatus?.stale || completeness < limits.minimumCompleteness) {
    action = 'wait';
    status = 'degraded';
    reasonCodes.push(dataStatus?.stale ? 'data-stale' : 'data-completeness-low');
  }
  if (probability === null || confidence === null || expectedReturn === null) {
    action = 'wait';
    status = 'degraded';
    reasonCodes.push('forecast-fields-incomplete');
  } else {
    if (confidence < limits.minimumConfidence) {
      action = 'wait';
      status = 'degraded';
      reasonCodes.push('confidence-low');
    }
    if (Math.abs(probability - 0.5) < limits.minimumProbabilityEdge) {
      action = 'wait';
      status = 'degraded';
      reasonCodes.push('event-probability-edge-low');
    }
  }
  if (disagreement.value !== null && disagreement.value > limits.maximumModelDisagreement) {
    action = 'wait';
    status = 'degraded';
    reasonCodes.push('model-disagreement-high');
  }
  if (risk.exceeded && (action === 'buy' || action === 'accumulate')) {
    action = 'hold';
    status = 'degraded';
    reasonCodes.push(...risk.reasons);
  }
  const duplicate = previousDuplicate(previousSignals, code, descriptor.horizon, action, generatedAt, cooldownDays);
  if (duplicate && action !== 'wait') {
    action = 'wait';
    status = 'degraded';
    reasonCodes.push('cooldown-active', 'duplicate-signal-merged');
  }

  return {
    code,
    ...descriptor,
    status,
    dataStatus: mergeDataStatus([status === 'ready' ? 'ready' : 'partial', dataStatus?.stale ? 'stale' : dataStatus?.status || 'ready']),
    action,
    eventProbability: probability === null ? null : round(probability),
    confidence: confidence === null ? null : round(confidence),
    dataCompleteness: round(completeness),
    expectedReturn: expectedReturn === null ? null : round(expectedReturn),
    modelDisagreement: disagreement,
    riskGate: risk,
    cooldown: duplicate ? { active: true, previousGeneratedAt: duplicate.generatedAt || duplicate.createdAt, days: cooldownDays } : { active: false, days: cooldownDays },
    trigger: probability === null ? null : { probabilityAtLeast: action === 'reduce' ? null : round(Math.max(0.5 + limits.minimumProbabilityEdge, 0.55)), expectedReturnSign: action === 'reduce' ? 'negative' : 'positive' },
    invalidation: 'new-data, regime-change, probability-edge-loss, risk-limit-breach, or forecast-expiry',
    reasonCodes: unique(reasonCodes.length ? reasonCodes : ['conditions-met']),
    generatedAt,
  };
}

export function governForecastSignals({
  code = null,
  forecasts = [],
  dataStatus = null,
  portfolioRisk = null,
  previousSignals = [],
  now = new Date().toISOString(),
  cooldownDays = 5,
  limits = {},
} = {}) {
  const resolvedLimits = {
    minimumConfidence: finite(limits.minimumConfidence) ?? 0.45,
    minimumCompleteness: finite(limits.minimumCompleteness) ?? 0.6,
    minimumProbabilityEdge: finite(limits.minimumProbabilityEdge) ?? 0.06,
    maximumModelDisagreement: finite(limits.maximumModelDisagreement) ?? 0.18,
    maxConcentration: finite(limits.maxConcentration) ?? 0.35,
    maxVolatility: finite(limits.maxVolatility) ?? 0.35,
    maxDrawdown: finite(limits.maxDrawdown) ?? 0.25,
  };
  const byHorizon = new Map((Array.isArray(forecasts) ? forecasts : []).map((forecast) => [Number(forecast.horizon), forecast]));
  const decisions = SIGNAL_HORIZONS.map((descriptor) => buildSignal({
    code,
    descriptor,
    forecast: byHorizon.get(descriptor.horizon),
    dataStatus,
    portfolioRisk,
    previousSignals,
    generatedAt: now,
    cooldownDays: Math.max(0, Math.trunc(Number(cooldownDays) || 0)),
    limits: resolvedLimits,
  }));
  const status = decisions.every((item) => item.status === 'unavailable')
    ? 'unavailable'
    : decisions.some((item) => item.status !== 'ready') ? 'partial' : 'ready';
  const warnings = unique(decisions.flatMap((item) => item.reasonCodes).filter((codeName) => codeName !== 'conditions-met'));
  const limitations = [
    'signals-are-conditional-research-output-and-never-place-orders',
    'probability-confidence-and-data-completeness-are-independent-fields',
  ];
  return {
    status,
    dataStatus: status,
    code,
    generatedAt: now,
    cooldownDays,
    limits: resolvedLimits,
    decisions,
    byHorizon: Object.fromEntries(decisions.map((item) => [item.horizon, item])),
    warnings,
    limitations,
    version: SIGNAL_GOVERNANCE_VERSION,
    trace: buildResearchTrace({
      asOf: dataStatus?.asOf || null,
      generatedAt: now,
      dataStatus: status,
      sourceRefs: dataStatus?.source ? [dataStatus.source] : [],
      warnings,
      limitations,
      ruleVersion: SIGNAL_GOVERNANCE_VERSION,
    }),
  };
}

