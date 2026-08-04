import test from 'node:test';
import assert from 'node:assert/strict';
import { buildResearchTrace, mergeDataStatus, unavailableSection } from '../server/lib/researchContract.js';
import { classifyMarketRegime } from '../server/analytics/marketRegime.js';
import { governForecastSignals } from '../server/analytics/signalGovernance.js';

const fixedNow = '2026-08-04T08:00:00.000Z';

function history(values) {
  return values.map((nav, index) => ({
    date: new Date(Date.UTC(2026, 0, 1 + index)).toISOString().slice(0, 10),
    nav,
  }));
}

test('research trace keeps time, source and version fields distinct', () => {
  const trace = buildResearchTrace({
    asOf: '2026-08-01',
    generatedAt: fixedNow,
    dataStatus: 'partial',
    sourceRefs: [{ id: 'source-a', asOf: '2026-08-01', fetchedAt: fixedNow }],
    warnings: ['partial-coverage'],
  });
  assert.equal(trace.asOf, '2026-08-01');
  assert.equal(trace.generatedAt, fixedNow);
  assert.equal(trace.dataStatus, 'partial');
  assert.equal(trace.sourceRefs[0].id, 'source-a');
  assert.match(trace.calculationVersion, /professional/);
  assert.equal(mergeDataStatus(['ready', 'unavailable']), 'partial');
  assert.equal(unavailableSection('missing').status, 'unavailable');
});

test('market regime separates trend and volatility states with fixed history', () => {
  const rising = history(Array.from({ length: 60 }, (_value, index) => 100 * (1.002 ** index)));
  const result = classifyMarketRegime(rising, { now: fixedNow });
  assert.equal(result.status, 'ready');
  assert.equal(result.regime, 'up_low_vol');
  assert.equal(result.generatedAt, fixedNow);
  assert.ok(result.confidence > 0.5);

  const unavailable = classifyMarketRegime(history([1, 1.01, 1.02]), { now: fixedNow });
  assert.equal(unavailable.status, 'unavailable');
});

test('four-horizon governance keeps probability, confidence and completeness independent', () => {
  const forecasts = [5, 20, 60, 252].map((horizon) => ({
    horizon,
    status: 'ready',
    directionProbability: 0.7,
    confidence: 0.8,
    expectedReturn: 0.03,
    modelProbabilities: [0.68, 0.72],
  }));
  const result = governForecastSignals({
    code: '017437',
    forecasts,
    dataStatus: { status: 'ready', stale: false, completeness: 0.9, asOf: '2026-08-01' },
    now: fixedNow,
  });
  assert.equal(result.decisions.length, 4);
  assert.equal(result.byHorizon[5].action, 'accumulate');
  assert.equal(result.byHorizon[5].eventProbability, 0.7);
  assert.equal(result.byHorizon[5].confidence, 0.8);
  assert.equal(result.byHorizon[5].dataCompleteness, 0.9);
});

test('signal governance refuses stale, disputed, duplicate and risk-exceeded actions', () => {
  const base = {
    horizon: 20,
    status: 'ready',
    directionProbability: 0.72,
    confidence: 0.8,
    expectedReturn: 0.04,
    modelProbabilities: [0.52, 0.8],
  };
  const disputed = governForecastSignals({
    code: '017437',
    forecasts: [base],
    dataStatus: { status: 'ready', completeness: 1 },
    now: fixedNow,
  });
  assert.equal(disputed.byHorizon[20].action, 'wait');
  assert.ok(disputed.byHorizon[20].reasonCodes.includes('model-disagreement-high'));

  const stale = governForecastSignals({
    code: '017437',
    forecasts: [{ ...base, modelProbabilities: [0.7, 0.72] }],
    dataStatus: { status: 'partial', stale: true, completeness: 0.5 },
    now: fixedNow,
  });
  assert.equal(stale.byHorizon[20].action, 'wait');
  assert.ok(stale.byHorizon[20].reasonCodes.includes('data-stale'));

  const risk = governForecastSignals({
    code: '017437',
    forecasts: [{ ...base, modelProbabilities: [0.7, 0.72] }],
    dataStatus: { status: 'ready', completeness: 1 },
    portfolioRisk: { concentration: { hhi: 0.5 } },
    now: fixedNow,
  });
  assert.equal(risk.byHorizon[20].action, 'hold');
  assert.ok(risk.byHorizon[20].reasonCodes.includes('portfolio-concentration-limit'));

  const duplicate = governForecastSignals({
    code: '017437',
    forecasts: [{ ...base, modelProbabilities: [0.7, 0.72] }],
    dataStatus: { status: 'ready', completeness: 1 },
    previousSignals: [{ code: '017437', horizon: 20, action: 'accumulate', generatedAt: '2026-08-02T08:00:00.000Z' }],
    now: fixedNow,
  });
  assert.equal(duplicate.byHorizon[20].action, 'wait');
  assert.ok(duplicate.byHorizon[20].reasonCodes.includes('cooldown-active'));
});

