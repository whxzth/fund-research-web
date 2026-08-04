import { round } from './math.js';
import { buildResearchTrace } from '../lib/researchContract.js';
import { classifyMarketRegime } from './marketRegime.js';

export const BACKTEST_VALIDATION_VERSION = 'backtest-validation-v1';

function selectRange(history, input) {
  return (Array.isArray(history) ? history : []).filter((item) => item.date >= input.startDate && item.date <= input.endDate);
}

function buyAndHoldBaseline(history, input) {
  const selected = selectRange(history, input);
  if (selected.length < 2) return { status: 'unavailable', reason: 'insufficient-history' };
  const start = Number(selected[0].nav);
  const end = Number(selected.at(-1).nav);
  if (!(start > 0) || !(end > 0)) return { status: 'unavailable', reason: 'invalid-nav' };
  const feeRate = Number(input.feeRate) || 0;
  const slippageRate = Number(input.slippageRate) || 0;
  const investable = Number(input.initialCash) / (1 + feeRate);
  const units = investable / (start * (1 + slippageRate));
  const finalValue = units * end;
  return {
    status: 'ready',
    method: 'initial-lump-sum-buy-and-hold',
    startDate: selected[0].date,
    endDate: selected.at(-1).date,
    finalValue: round(finalValue),
    return: round(finalValue / Number(input.initialCash) - 1),
    assumptions: { feeRate, slippageRate, distributions: 'embedded-in-analysis-nav-when-available' },
  };
}

function nextDayExecutionCheck(trades = []) {
  const relevant = trades.filter((trade) => trade.signalDate && trade.executionDate);
  if (!relevant.length) return { status: 'partial', checkedTrades: 0, violations: [], reason: 'strategy-has-no-dated-signals' };
  const violations = relevant.filter((trade) => trade.executionDate <= trade.signalDate).map((trade) => ({ signalDate: trade.signalDate, executionDate: trade.executionDate }));
  return {
    status: violations.length ? 'failed' : 'ready',
    checkedTrades: relevant.length,
    violations,
    rule: 'execution-date-must-be-after-signal-date',
  };
}

function walkForwardSchedule(history, input) {
  const selected = selectRange(history, input);
  const trainSize = Math.min(252, Math.max(60, Math.floor(selected.length * 0.6)));
  const testSize = Math.min(63, Math.max(20, Math.floor(selected.length * 0.2)));
  if (selected.length < trainSize + testSize) {
    return { status: 'unavailable', folds: [], reason: 'insufficient-observations-for-train-test-split' };
  }
  const folds = [];
  for (let trainEnd = trainSize - 1; trainEnd + testSize < selected.length; trainEnd += testSize) {
    folds.push({
      trainStart: selected[0].date,
      trainEnd: selected[trainEnd].date,
      testStart: selected[trainEnd + 1].date,
      testEnd: selected[Math.min(selected.length - 1, trainEnd + testSize)].date,
    });
  }
  return {
    status: 'partial',
    folds,
    trainSize,
    testSize,
    limitation: 'fold-schedule-is-ready-but-the-current-rule-strategy-does-not-retrain-a-model-per-fold',
  };
}

function regimeBreakdown(history, result, input) {
  const selected = selectRange(history, input);
  if (selected.length < 60) return { status: 'unavailable', rows: [], reason: 'insufficient-history' };
  const buckets = new Map();
  for (let end = 59; end < selected.length; end += 20) {
    const window = selected.slice(Math.max(0, end - 59), end + 1);
    const regime = classifyMarketRegime(window, { now: selected[end].date + 'T00:00:00.000Z' });
    if (!buckets.has(regime.regime)) buckets.set(regime.regime, { regime: regime.regime, observations: 0 });
    buckets.get(regime.regime).observations += Math.min(20, selected.length - end);
  }
  return {
    status: 'partial',
    rows: [...buckets.values()],
    limitation: 'regime-counts-describe-market-windows; strategy-return-attribution-by-regime-needs daily strategy PnL',
    strategyFinalValue: result?.performance?.finalValue ?? null,
  };
}

export function buildBacktestValidation({ history = [], input = {}, result = {}, generatedAt = new Date().toISOString(), sourceRefs = [] } = {}) {
  const noLookAhead = nextDayExecutionCheck(result.trades || []);
  const benchmark = buyAndHoldBaseline(history, input);
  const walkForward = walkForwardSchedule(history, input);
  const regimes = regimeBreakdown(history, result, input);
  const costsReady = [input.feeRate, input.slippageRate, input.taxRate].every((value) => Number.isFinite(Number(value)));
  const warnings = [];
  const limitations = [
    'survivorship-bias-cannot-be-eliminated-for-a-single-current-fund-history',
    'publication-timestamp-availability-is-not-provided-by-the-current-nav-source',
    'backtest-and-simulation-results-are-not-future-return-promises',
  ];
  if (noLookAhead.status === 'failed') warnings.push('look-ahead-execution-violation-detected');
  if (!costsReady) warnings.push('one-or-more-cost-assumptions-missing');
  const dataStatus = noLookAhead.status === 'failed' ? 'unavailable' : [benchmark.status, walkForward.status, regimes.status].includes('unavailable') ? 'partial' : 'ready';
  return {
    status: dataStatus,
    dataStatus,
    generatedAt,
    version: BACKTEST_VALIDATION_VERSION,
    checks: {
      noLookAhead,
      dataAvailability: { status: 'partial', navDateAvailable: true, publicationTimestampAvailable: false },
      survivorshipBias: { status: 'unavailable', protected: false, reason: 'historical-universe-membership-not-available' },
      transactionRules: { status: costsReady ? 'ready' : 'partial', feeRate: input.feeRate, slippageRate: input.slippageRate, taxRate: input.taxRate, execution: 'next-observation-when-signaled' },
      walkForward,
      benchmark,
      regimes,
      reproducibility: { status: 'ready', deterministic: true, parameterSnapshot: { ...input }, randomSeed: null },
    },
    warnings,
    limitations,
    trace: buildResearchTrace({
      asOf: input.endDate || history.at(-1)?.date || null,
      generatedAt,
      dataStatus,
      sourceRefs,
      warnings,
      limitations,
      calculationVersion: BACKTEST_VALIDATION_VERSION,
    }),
  };
}

