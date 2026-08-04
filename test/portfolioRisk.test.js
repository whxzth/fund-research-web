import test from 'node:test';
import assert from 'node:assert/strict';
import { computePortfolioRisk } from '../server/analytics/portfolioRisk.js';

test('portfolio risk reports concentration and stress scenarios without invented volatility', () => {
  const report = computePortfolioRisk({
    holdings: [
      { code: '017437', shares: 100, latestNav: 1, cost: 1, targetWeight: 0.3 },
      { code: '023350', shares: 50, latestNav: 2, cost: 2 },
    ],
    cash: 50,
    analyses: [{ code: '017437', metrics: { risk: { annualizedVolatility: 0.2, currentDrawdown: -0.1 } }, forecasts: [{ horizon: 20, expectedReturn: 0.03 }] }],
    shocks: [-0.1, 0.1],
  });
  assert.equal(report.status, 'partial');
  assert.equal(report.stress.length, 2);
  assert.equal(report.missingVolatility[0], '023350');
  assert.ok(report.concentration.effectivePositions > 1);
  assert.equal(report.rebalance[0].action, 'sell');
});
