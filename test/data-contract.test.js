import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeFundHistory } from '../server/data/eastmoney.js';
import { calculateMetrics } from '../server/analytics/metrics.js';
import { buildForecasts } from '../server/analytics/forecast.js';
import { parseAssignments } from '../server/data/remote-script.js';

function history(observations = 900) {
  return Array.from({ length: observations }, (_, index) => {
    const nav = Math.exp(index * 0.00035 + Math.sin(index / 17) * 0.035);
    return {
      date: new Date(Date.UTC(2021, 0, 4 + index)).toISOString().slice(0, 10),
      timestamp: Date.UTC(2021, 0, 4 + index),
      nav,
      unitNav: nav,
      dailyChange: null,
      distribution: null,
    };
  });
}

test('incomplete accumulated NAV never mixes into the analysis series', () => {
  const netWorth = Array.from({ length: 35 }, (_, index) => ({
    x: Date.UTC(2024, 0, index + 1),
    y: 1 + index * 0.01,
    equityReturn: 1,
  }));
  const accumulated = netWorth.slice(0, 34).map((item, index) => [item.x, 2 + index * 0.01]);
  const normalized = normalizeFundHistory(netWorth, accumulated);

  assert.equal(normalized.navBasis, 'unit_nav');
  assert.ok(normalized.history.every((item) => item.nav === item.unitNav));
  assert.ok(Math.abs(normalized.quality.accumulatedCoverage - 34 / 35) < 0.000001);
});

test('metrics expose daily return, tail risk, and consistent downside ratios', () => {
  const result = calculateMetrics(history(800), { riskFreeRate: 0.02 });
  assert.ok(Number.isFinite(result.returns.days1));
  assert.ok(Number.isFinite(result.risk.valueAtRisk95));
  assert.ok(Number.isFinite(result.risk.conditionalValueAtRisk95));
  assert.ok(result.risk.conditionalValueAtRisk95 <= result.risk.valueAtRisk95);
  assert.equal(result.riskFreeRate, 0.02);
});

test('forecast exposes calibrated probabilities and non-overlap validation evidence', () => {
  const forecasts = buildForecasts(history(), [5, 20, 60]);
  for (const forecast of forecasts) {
    assert.equal(forecast.status, 'ready');
    assert.ok(forecast.directionProbability >= 0 && forecast.directionProbability <= 1);
    assert.ok(forecast.calibration);
    assert.ok(forecast.validation.samples > 0);
    assert.ok(Number.isFinite(forecast.validation.brierScore));
    assert.ok(forecast.effectiveAnalogCount >= 1);
  }
});

test('optional metadata is ignored when an upstream value is not a literal', () => {
  const result = parseAssignments(
    'var required = "safe"; var optional = globalThis.secret;',
    ['required', 'optional'],
    { optionalNames: ['optional'] },
  );
  assert.equal(result.required, 'safe');
  assert.equal(result.optional, undefined);
});
