import test from 'node:test';
import assert from 'node:assert/strict';
import { runBacktest, xirr } from '../server/analytics/backtest-v2.js';
import { buildForecasts } from '../server/analytics/forecast.js';
import { buildIndicatorSeries } from '../server/analytics/indicators.js';
import { calculateMetrics, maximumDrawdown } from '../server/analytics/metrics.js';

function syntheticHistory(observations = 900) {
  const history = [];
  const cursor = new Date('2021-01-04T00:00:00Z');
  while (history.length < observations) {
    const day = cursor.getUTCDay();
    if (day !== 0 && day !== 6) {
      const index = history.length;
      const nav = Math.exp(index * 0.00035 + Math.sin(index / 27) * 0.045 + Math.sin(index / 9) * 0.008);
      history.push({
        date: cursor.toISOString().slice(0, 10),
        timestamp: cursor.getTime(),
        nav,
        unitNav: nav,
        dailyChange: null,
        distribution: null,
      });
    }
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return history;
}

test('indicators and metrics remain finite on a long price series', () => {
  const history = syntheticHistory();
  const indicators = buildIndicatorSeries(history);
  const metrics = calculateMetrics(history);
  assert.equal(indicators.length, history.length);
  assert.ok(Number.isFinite(indicators.at(-1).sma20));
  assert.ok(Number.isFinite(indicators.at(-1).rsi14));
  assert.ok(Number.isFinite(metrics.risk.annualizedVolatility));
  assert.ok(metrics.risk.maximumDrawdown <= 0);
  assert.ok(metrics.ratios.positiveDayRate >= 0 && metrics.ratios.positiveDayRate <= 1);
});

test('multi-horizon forecasts expose bounded probabilities and ordered intervals', () => {
  const forecasts = buildForecasts(syntheticHistory(), [5, 20, 60]);
  assert.deepEqual(forecasts.map((item) => item.horizon), [5, 20, 60]);
  for (const forecast of forecasts) {
    assert.equal(forecast.status, 'ready');
    assert.ok(forecast.directionProbability >= 0 && forecast.directionProbability <= 1);
    assert.ok(forecast.confidence >= 0 && forecast.confidence <= 1);
    assert.ok(forecast.interval.low <= forecast.interval.high);
    assert.ok(forecast.validation.samples > 0);
  }
});

test('long horizon baseline exposes explicit rolling distribution evidence', () => {
  const forecast = buildForecasts(syntheticHistory(), [252])[0];
  assert.equal(forecast.status, 'ready');
  assert.equal(forecast.methodology, 'rolling-horizon-return-distribution-baseline');
  assert.ok(forecast.validation.samples >= 12);
  assert.ok(forecast.warning.includes('长期基线'));
});
test('DCA invests once per month and executes every signal on a later trading day', () => {
  const history = syntheticHistory(620);
  const result = runBacktest(history, {
    strategy: 'dca',
    startDate: history[100].date,
    endDate: history.at(-1).date,
    initialCash: 100_000,
    recurringContribution: 2_000,
    contributionDay: 1,
    feeRate: 0.0015,
    tradeFraction: 1,
    rebalanceDays: 20,
    buyThreshold: 25,
    sellThreshold: -25,
  });
  assert.ok(result.trades.length > 12);
  const months = new Set(result.trades.map((trade) => trade.signalDate.slice(0, 7)));
  assert.equal(months.size, result.trades.length);
  assert.ok(result.trades.every((trade) => trade.executionDate > trade.signalDate));
  assert.ok(result.equityCurve.every((point) => point.cash >= -1e-8 && point.units >= -1e-8));
  assert.ok(result.performance.maximumDrawdown <= 0);
  assert.ok(Number.isFinite(result.performance.moneyWeightedReturn));
});

test('xirr solves a simple annual investment and drawdown uses peak-to-trough loss', () => {
  const rate = xirr([
    { date: '2024-01-01', amount: -100 },
    { date: '2025-01-01', amount: 110 },
  ]);
  assert.ok(Math.abs(rate - 0.1) < 0.001);
  const drawdown = maximumDrawdown([
    { date: '2024-01-01', nav: 100 },
    { date: '2024-02-01', nav: 120 },
    { date: '2024-03-01', nav: 90 },
    { date: '2024-04-01', nav: 105 },
  ]);
  assert.equal(drawdown.value, -0.25);
  assert.equal(drawdown.peakDate, '2024-02-01');
  assert.equal(drawdown.troughDate, '2024-03-01');
});
