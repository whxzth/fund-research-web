import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchFundAnalysis, runBacktest } from '../src/lib/apiAdapter.js';

function jsonResponse(data) {
  return new Response(JSON.stringify({ ok: true, data }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

test('API adapter keeps missing values null and converts ratio fields exactly once', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const path = String(url);
    if (path === '/api/session') return jsonResponse({ token: 'test-token' });
    if (path.startsWith('/api/funds/017437/analysis')) {
      return jsonResponse({
        dataAsOf: '2026-08-01',
        fund: { code: '017437', name: 'Test Fund', instrumentType: 'fund' },
        metrics: {
          latestNav: null,
          returns: { days1: null, days20: 0.0125 },
          risk: { maximumDrawdown: null, annualizedVolatility: null },
          ratios: { sharpe: null },
        },
        history: [{ date: '2026-08-01', nav: 1, unitNav: 1 }],
        series: [{ date: '2026-08-01', nav: 1, sma20: 0.9, sma60: null }],
        forecasts: [{
          horizon: 20,
          status: 'ready',
          directionProbability: 0.01,
          rawDirectionProbability: null,
          expectedReturn: null,
          interval: { low: null, high: 0.02 },
          confidence: null,
          validation: { directionalAccuracy: null, meanAbsoluteError: null },
          calibration: { rawProbability: null, calibratedProbability: 0.01 },
        }],
        signal: { action: 'hold', confidence: null },
      });
    }
    if (path === '/api/backtest') {
      return jsonResponse({
        performance: {
          finalValue: null,
          timeWeightedReturn: null,
          moneyWeightedReturn: 0.01,
          annualizedTimeWeightedReturn: null,
          maximumDrawdown: null,
          totalFees: null,
          totalSlippage: null,
          totalTaxes: null,
          sharpe: null,
        },
        trades: [{
          executionDate: '2026-08-01',
          units: 12.5,
          price: 1.2,
          grossAmount: 15,
          fee: null,
          signalScore: null,
          executionRule: 'next_trading_day_nav',
        }],
        equityCurve: [],
      });
    }
    throw new Error(`Unexpected request: ${path}`);
  };

  try {
    const analysis = await fetchFundAnalysis('017437');
    assert.equal(analysis.metrics.return1d, null);
    assert.equal(analysis.metrics.return1m, 1.25);
    assert.equal(analysis.metrics.maxDrawdown, null);
    assert.equal(analysis.forecasts[0].probabilityUp, 1);
    assert.equal(analysis.forecasts[0].expectedReturn, null);
    assert.equal(analysis.forecasts[0].rangeHigh, 2);
    assert.equal(analysis.forecasts[0].validation.directionalAccuracy, null);
    assert.equal(analysis.signal.confidenceValue, null);
    assert.equal(analysis.series[0].ma20, 0.9);
    assert.equal(analysis.series[0].ma60, null);

    const backtest = await runBacktest({ code: '017437', strategy: 'signal' });
    assert.equal(backtest.metrics.finalValue, null);
    assert.equal(backtest.metrics.totalReturn, null);
    assert.equal(backtest.metrics.xirr, 1);
    assert.equal(backtest.trades[0].amount, 15);
    assert.equal(backtest.trades[0].units, 12.5);
    assert.equal(backtest.trades[0].signal, 'next_trading_day_nav');
  } finally {
    globalThis.fetch = originalFetch;
  }
});
