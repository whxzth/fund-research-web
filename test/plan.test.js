import test from 'node:test';
import assert from 'node:assert/strict';
import { buildForecasts } from '../server/analytics/forecast.js';
import { buildIndicatorSeries, currentIndicators } from '../server/analytics/indicators.js';
import { calculateMetrics } from '../server/analytics/metrics.js';
import { createSignal } from '../server/analytics/signal.js';
import { buildInvestmentPlan } from '../server/analytics/plan.js';

function history(size = 900) {
  const values = [];
  for (let index = 0; index < size; index += 1) {
    const date = new Date(Date.UTC(2022, 0, 3 + index));
    if ([0, 6].includes(date.getUTCDay())) continue;
    values.push({ date: date.toISOString().slice(0, 10), nav: Math.exp(index * 0.0002 + Math.sin(index / 19) * 0.03), unitNav: 1 });
  }
  return values;
}

test('investment plan returns executable boundaries and scenarios', () => {
  const series = history();
  const metrics = calculateMetrics(series);
  const indicators = currentIndicators(series);
  const forecasts = buildForecasts(series, [5, 20, 60]);
  const dataStatus = { asOf: series.at(-1).date, instrumentType: 'fund', stale: false, quality: { warnings: [] } };
  const signal = createSignal({ metrics, indicators, forecasts, riskProfile: 'balanced', dataStatus });
  const plan = buildInvestmentPlan({ fund: { code: '000001', latestAnalysisNav: series.at(-1).nav }, metrics, indicators, forecasts, signal, riskProfile: 'balanced', dataStatus });
  assert.equal(plan.scenarios.length, 3);
  assert.ok(plan.entry.rangeLow < plan.entry.rangeHigh);
  assert.ok(plan.exits.stopLoss < plan.entry.referencePrice);
  assert.ok(plan.reviewDate);
  assert.ok(Array.isArray(plan.invalidation));
  assert.equal(plan.execution.productRules.status, 'manual_verification_required');
  assert.ok(plan.execution.productRules.requiredChecks.length >= 4);
});

test('stale data blocks new allocation', () => {
  const series = history();
  const metrics = calculateMetrics(series);
  const indicators = currentIndicators(series);
  const forecasts = buildForecasts(series, [20]);
  const dataStatus = { asOf: series.at(-1).date, instrumentType: 'fund', stale: true, quality: { warnings: [] } };
  const signal = createSignal({ metrics, indicators, forecasts, riskProfile: 'balanced', dataStatus });
  const plan = buildInvestmentPlan({ fund: { code: '000001', latestAnalysisNav: series.at(-1).nav }, metrics, indicators, forecasts, signal, riskProfile: 'balanced', dataStatus });
  assert.equal(plan.status, 'wait');
  assert.equal(plan.targetWeight, 0);
  assert.ok(plan.warnings.some((item) => item.includes('新鲜度')));
});
