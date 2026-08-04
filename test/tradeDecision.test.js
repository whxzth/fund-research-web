import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTradeDecisions, DECISION_PERIODS, parseFundCodes } from '../src/lib/tradeDecision.js';

function fund(code, action, overrides = {}) {
  return {
    code,
    name: `基金${code}`,
    latestNav: 1,
    score: 70,
    instrumentType: 'fund',
    signal: { actionCode: action, reasons: ['测试信号'] },
    forecast: { horizon: 20, probabilityUp: 70, expectedReturn: 2, confidenceValue: 0.6 },
    plan: {
      status: 'ready',
      action,
      targetWeight: 0.8,
      confidence: 0.6,
      entry: { firstBatchWeight: 0.8, confirmation: '下一交易日确认' },
      exits: { reduceFraction: 0.35 },
      invalidation: ['信号转弱'],
      ...overrides,
    },
  };
}

test('fund code parser accepts comma variants and removes duplicates', () => {
  const parsed = parseFundCodes('017437，023350, 017437；bad');
  assert.deepEqual(parsed.codes, ['017437', '023350']);
  assert.deepEqual(parsed.invalid, ['bad']);
  assert.equal(parsed.duplicateCount, 1);
});

test('buy decisions share one cash budget without over-allocation', () => {
  const result = buildTradeDecisions({
    items: [fund('000001', 'buy'), fund('000002', 'buy')],
    tradeBudget: 100,
  });
  assert.equal(result.summary.buy, 2);
  assert.ok(result.account.plannedBuyAmount <= 100);
  assert.equal(result.account.remainingBudget, 0);
  assert.equal(result.items.reduce((sum, item) => sum + item.operation.estimatedAmount, 0), 100);
});

test('reduce decision converts held units to a redemption instruction', () => {
  const result = buildTradeDecisions({
    items: [fund('000003', 'reduce')],
    holdings: [{ code: '000003', shares: 100, latestNav: 1, cost: 0.8 }],
    tradeBudget: 500,
  });
  const item = result.items[0];
  assert.equal(item.operation.action, 'redeem');
  assert.equal(item.operation.estimatedShares, 35);
  assert.equal(item.operation.estimatedAmount, 35);
  assert.equal(result.account.plannedRedemptionValue, 35);
  assert.equal(result.account.tradeBudget, 500);
});

test('a sell signal without a matching holding does not create a fake redemption', () => {
  const result = buildTradeDecisions({ items: [fund('000004', 'sell')], tradeBudget: 1000 });
  assert.equal(result.items[0].operation.action, 'wait');
  assert.equal(result.account.plannedRedemptionValue, 0);
});
test('decision periods use distinct forecast horizons and position scales', () => {
  assert.deepEqual(Object.values(DECISION_PERIODS).map((item) => item.horizon), [5, 20, 60, 252]);
  const ultra = buildTradeDecisions({ items: [fund('000005', 'buy')], tradeBudget: 1000, decisionPeriod: 'ultra' });
  const long = buildTradeDecisions({ items: [fund('000005', 'buy')], tradeBudget: 1000, decisionPeriod: 'long' });
  assert.equal(ultra.period.horizon, 5);
  assert.equal(long.period.horizon, 252);
  assert.ok(ultra.items[0].position.targetWeight < long.items[0].position.targetWeight);
  assert.ok(ultra.items[0].warnings.some((item) => item.includes('短期赎回费')));
});

test('selected bearish horizon can reduce a holding even when the base plan is hold', () => {
  const item = fund('000006', 'hold');
  item.forecast = { horizon: 60, probabilityUp: 35, expectedReturn: -3, confidenceValue: 0.7 };
  const result = buildTradeDecisions({
    items: [item],
    holdings: [{ code: '000006', shares: 100, latestNav: 1 }],
    tradeBudget: 500,
    decisionPeriod: 'medium',
  });
  assert.equal(result.items[0].operation.action, 'redeem');
  assert.equal(result.items[0].operation.estimatedShares, 50);
  assert.equal(result.items[0].horizonDecision.outlookLabel, '偏弱');
});
test('normalized percentage points are not scaled a second time', () => {
  const item = fund('000007', 'hold');
  item.forecast = { horizon: 20, probabilityUp: 1, expectedReturn: -1, confidenceValue: 0.7 };
  const result = buildTradeDecisions({
    items: [item],
    holdings: [{ code: '000007', shares: 100, latestNav: 1 }],
    tradeBudget: 500,
  });
  assert.equal(result.items[0].horizonDecision.probabilityUp, 1);
  assert.equal(result.items[0].horizonDecision.code, 'bearish');
  assert.equal(result.items[0].operation.action, 'redeem');
});
