import test from 'node:test';
import assert from 'node:assert/strict';
import {
  finiteNumber,
  formatCurrency,
  formatNumber,
  formatPercent,
  percentFromRatio,
} from '../src/lib/numeric.js';

test('numeric helpers preserve missing values instead of coercing them to zero', () => {
  for (const value of [null, undefined, '', '   ']) {
    assert.equal(finiteNumber(value), null);
    assert.equal(formatNumber(value), '--');
    assert.equal(formatCurrency(value), '--');
    assert.equal(formatPercent(value), '--');
  }
  assert.equal(formatNumber(0), '0.00');
  assert.equal(formatPercent(0), '0.0%');
});

test('ratio conversion is explicit and keeps null distinct from zero', () => {
  assert.equal(percentFromRatio(null), null);
  assert.equal(percentFromRatio(0), 0);
  assert.equal(percentFromRatio(0.01), 1);
});
