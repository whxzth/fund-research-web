import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateAnnualizedReturn,
  calculateCorrelation,
  calculateProfessionalMetrics,
  calculateReturnAttribution,
} from '../server/analytics/professionalMetrics.js';

const EPSILON = 1e-9;

function close(actual, expected, tolerance = EPSILON) {
  assert.ok(Number.isFinite(actual), `expected finite value, got ${actual}`);
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not within ${tolerance} of ${expected}`);
}

function datedValues(values, start = '2024-01-01') {
  return values.map((nav, index) => ({
    date: new Date(Date.UTC(2024, 0, 1 + index)).toISOString().slice(0, 10),
    nav,
  }));
}

test('professional metrics calculate rolling, annualized and risk-adjusted values from fixed NAV samples', () => {
  const history = datedValues([100, 101, 102.01, 103.0301, 104.060401]);
  const result = calculateProfessionalMetrics({ history, riskFreeRate: 0, rollingWindows: [2, 4] });
  assert.equal(result.status, 'partial');
  assert.equal(result.sampleSize.portfolioReturns, 4);
  close(result.totalReturn.value, 0.04060401, 1e-10);
  close(result.rollingReturns[2].latest, 0.0201, 1e-10);
  close(result.rollingReturns[2].latestAnnualized, (1.0201 ** (252 / 2)) - 1, 1e-6);
  close(result.annualizedReturn.value, (1.04060401 ** (252 / 4)) - 1, 1e-6);
  assert.equal(result.benchmarkRelative.alpha.value, null);
  assert.equal(result.benchmarkRelative.beta.status, 'unavailable');
  assert.ok(result.warnings.some((item) => item.includes('benchmark-missing')));
  assert.equal(result.attribution.status, 'unavailable');
  assert.equal(result.attribution.components.benchmark, null);
  assert.equal(result.attribution.components.alpha, null);
});

test('benchmark-relative metrics use date intersection and do not fabricate missing periods', () => {
  const portfolio = [
    { date: '2024-01-01', nav: 100 },
    { date: '2024-01-02', nav: 102 },
    { date: '2024-01-03', nav: 101.49 },
    { date: '2024-01-04', nav: 103.5149 },
    { date: '2024-01-05', nav: 105.585498 },
  ];
  const benchmark = [
    { date: '2024-01-01', nav: 100 },
    { date: '2024-01-02', nav: 101 },
    { date: '2024-01-03', nav: 101.505 },
    { date: '2024-01-05', nav: 102.52005 },
  ];
  const result = calculateProfessionalMetrics({ portfolioHistory: portfolio, benchmarkHistory: benchmark, riskFreeRate: 0, rollingWindows: [] });
  assert.equal(result.status, 'ready');
  assert.equal(result.sampleSize.benchmarkOverlap, 3);
  assert.equal(result.benchmarkRelative.alignment, 'date-intersection');
  close(result.benchmarkRelative.correlation.value, 1, 0.01);
  close(result.benchmarkRelative.excessWinRate.value, 2 / 3, 1e-8);
  assert.ok(result.benchmarkRelative.trackingError.value >= 0);
  assert.equal(result.benchmarkRelative.alpha.approximate, true);
  assert.equal(result.attribution.status, 'approximate');
});

test('risk ratios expose explicit unavailable states for degenerate samples', () => {
  const result = calculateProfessionalMetrics({ history: datedValues([100, 100, 100]), riskFreeRate: 0, rollingWindows: [5] });
  assert.equal(result.riskAdjusted.sharpe.status, 'unavailable');
  assert.equal(result.riskAdjusted.sortino.status, 'unavailable');
  assert.equal(result.riskAdjusted.calmar.status, 'unavailable');
  assert.equal(result.rollingReturns[5].status, 'unavailable');
  assert.equal(result.benchmarkRelative.correlation.value, null);
});

test('holding attribution is explicit linearized approximation when benchmark is absent', () => {
  const attribution = calculateReturnAttribution({
    portfolioHistory: datedValues([100, 102, 105]),
    holdings: [
      { code: 'A', weight: 0.6, annualizedReturn: 0.1 },
      { code: 'B', weight: 0.4, annualizedReturn: 0.05 },
    ],
  });
  assert.equal(attribution.status, 'approximate');
  close(attribution.components[0].annualizedContribution, 0.06, 1e-12);
  close(attribution.components[1].annualizedContribution, 0.02, 1e-12);
  assert.equal(attribution.residual !== null, true);
  assert.ok(attribution.warnings.some((item) => item.includes('linearized')));
});

test('public helpers use fixed decimal returns and transparent correlation alignment', () => {
  const annualized = calculateAnnualizedReturn([0.01, 0.01], 252);
  close(annualized.value, 1.01 ** 252 - 1, 1e-6);
  const correlation = calculateCorrelation([0.01, 0.02, 0.03], [0.01, 0.02, 0.04]);
  close(correlation.value, 0.981980506, 1e-8);
  assert.equal(correlation.sampleSize, 3);
});

test('plain decimal returns and zero-variance benchmark expose strict statuses', () => {
  const rolling = calculateProfessionalMetrics({ history: [{ return: 0.01 }, { return: -0.01 }, { return: 0.02 }], rollingWindows: [2] });
  assert.equal(rolling.sampleSize.portfolioReturns, 3);
  close(rolling.rollingReturns[2].latest, 0.0098, 1e-10);
  const flat = calculateCorrelation([0.01, 0.02], [0, 0]);
  assert.equal(flat.status, 'unavailable');
  assert.equal(flat.reason, 'zero-variance-series');
});

test('golden benchmark sample verifies alpha, beta, information, capture and excess metrics', () => {
  const dates = ['2024-01-01', '2024-02-01', '2024-03-01', '2024-04-01', '2024-05-01'];
  const portfolio = [0.02, -0.01, 0.03, -0.02, 0.01].map((value, index) => ({ date: dates[index], return: value }));
  const benchmark = [0.01, -0.02, 0.02, -0.01, 0.005].map((value, index) => ({ date: dates[index], return: value }));
  const result = calculateProfessionalMetrics({
    history: portfolio,
    benchmark,
    riskFreeRate: 0,
    periodsPerYear: 12,
    rollingWindows: [3],
  });
  close(result.riskAdjusted.sharpe.value, 1.00232288, 1e-8);
  close(result.riskAdjusted.sortino.value, 2.07846097, 1e-8);
  close(result.benchmarkRelative.alpha.value, 0.05764706, 1e-8);
  close(result.benchmarkRelative.beta.value, 1.19607843, 1e-8);
  close(result.benchmarkRelative.correlation.value, 0.92107612, 1e-8);
  close(result.benchmarkRelative.informationRatio.value, 2, 1e-10);
  close(result.benchmarkRelative.trackingError.value, 0.03, 1e-10);
  close(result.benchmarkRelative.upsideCapture.value, 1.79603897, 1e-8);
  close(result.benchmarkRelative.downsideCapture.value, 1, 1e-10);
  close(result.benchmarkRelative.excessWinRate.value, 0.8, 1e-10);
  close(result.attribution.components.benchmark, 0.01295126, 1e-8);
  close(result.attribution.components.alpha, 0.05764706, 1e-8);
  close(result.attribution.components.residual, 0.00163204, 1e-8);
  assert.equal(result.methodology.riskFreeRate.source, 'configured-annual-rate');
  assert.equal(result.asOf, '2024-05-01');
});

test('Calmar uses NAV peak-to-trough drawdown and does not flag the initial NAV as invalid', () => {
  const result = calculateProfessionalMetrics({
    history: datedValues([100, 110, 99, 108]),
    riskFreeRate: 0,
    periodsPerYear: 3,
    rollingWindows: [],
  });
  close(result.annualizedReturn.value, 0.08, 1e-10);
  close(result.risk.maximumDrawdown.value, -0.1, 1e-10);
  close(result.riskAdjusted.calmar.value, 0.8, 1e-10);
  assert.equal(result.warnings.some((item) => item.includes('invalid-observations-dropped')), false);
});
