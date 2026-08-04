import test, { after } from 'node:test';
import { rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { closeDatabase } from '../server/data/database.js';
import { dismissPortfolioReminder, exportPortfolioState, getDuePortfolioReminders, getForecastPerformance, getPortfolioState, importPortfolioState, listPortfolioBackups, recordForecastEvaluation, recordForecastPredictions, recordPortfolioTransaction, restorePortfolioBackup, savePortfolioState } from '../server/services/portfolioStore.js';

const filename = path.join(os.tmpdir(), 'fund-research-store-' + process.pid + '-' + Date.now() + '.sqlite');
after(() => {
  closeDatabase();
  for (const suffix of ['', '-shm', '-wal']) rmSync(filename + suffix, { force: true });
});

test('portfolio state persists and rejects duplicate fund codes', () => {
  closeDatabase();
  const saved = savePortfolioState({ holdings: [{ code: '017437', name: '娴嬭瘯鍩洪噾', shares: 10, cost: 1.2 }], watchlist: ['023350'], transactions: [] }, { filename });
  assert.equal(saved.holdings[0].code, '017437');
  assert.equal(saved.revision, 1);
  assert.equal(getPortfolioState({ filename }).watchlist[0].code, '023350');
  assert.throws(() => savePortfolioState({ holdings: [{ code: '017437' }, { code: '017437' }] }, { filename }), /duplicate fund code/);
  const metadata = savePortfolioState({ watchlist: [{ code: '023350', name: 'TestFund', signal: { label: 'WATCH', tone: 'positive' } }], holdings: [{ code: '017437', plan: { actionLabel: 'BUY_BATCH', entry: { firstBatchWeight: 0.1 } } }] }, { filename });
  assert.equal(metadata.watchlist[0].name, 'TestFund');
  assert.equal(metadata.holdings[0].plan, 'BUY_BATCH');
  assert.equal(metadata.holdings[0].plan, 'BUY_BATCH');
  assert.throws(() => savePortfolioState({ settings: { cash: 10 }, revision: saved.revision }, { filename }), (error) => error.status === 409);
  assert.equal(metadata.watchlist[0].name, 'TestFund');
});

test('due reminders can be queried and dismissed', () => {
  savePortfolioState({ reminders: [{ id: 'rem-1', code: '017437', date: '2026-08-01', type: 'plan-review' }] }, { filename });
  assert.equal(getDuePortfolioReminders({ date: '2026-08-03', filename }).length, 1);
  dismissPortfolioReminder('rem-1', { filename });
  assert.equal(getDuePortfolioReminders({ date: '2026-08-03', filename }).length, 0);
});
test('forecast evaluation summary reports accuracy and brier score', () => {
  recordForecastEvaluation({ code: '017437', horizon: 20, signalDate: '2026-07-01', predictedProbability: 0.7, predictedReturn: 0.04, actualReturn: 0.02, modelVersion: 'test' }, { filename });
  const report = getForecastPerformance({ filename, horizon: 20 });
  assert.equal(report.samples, 1);
  assert.equal(report.summary[0].directionalAccuracy, 1);
  assert.ok(report.summary[0].brierScore < 0.1);
});
test('generated forecast ledger settles only after the horizon is observed', () => {
  const history = Array.from({ length: 20 }, (_, index) => ({
    date: '2026-01-' + String(index + 1).padStart(2, '0'),
    nav: 1 + index * 0.01,
  }));
  const forecast = { status: 'ready', horizon: 5, directionProbability: 0.65, expectedReturn: 0.04 };
  const first = recordForecastPredictions({
    code: '099999',
    signalDate: '2026-01-10',
    forecasts: [forecast],
    history: history.slice(0, 10),
    modelVersion: 'ledger-test',
    dataVersion: 'v1',
  }, { filename });
  assert.equal(first.inserted, 1);
  assert.equal(first.settled, 0);
  const second = recordForecastPredictions({
    code: '099999',
    signalDate: '2026-01-20',
    forecasts: [forecast],
    history,
    modelVersion: 'ledger-test',
    dataVersion: 'v2',
  }, { filename });
  assert.equal(second.settled, 1);
  const report = getForecastPerformance({ filename, code: '099999', horizon: 5 });
  assert.equal(report.samples, 1);
  assert.equal(report.pending, 1);
  assert.equal(report.recent[0].source, 'generated');
});
test('portfolio import creates an exportable backup and transaction audit', () => {
  const imported = importPortfolioState({ holdings: [{ code: '020900', shares: 2 }], settings: { maxWeight: 0.4 } }, { filename });
  assert.equal(imported.holdings[0].code, '020900');
  const afterTransaction = recordPortfolioTransaction({ type: 'buy', code: '020900', units: 2, nav: 1.5, amount: 3 }, { filename });
  assert.equal(afterTransaction.transactions.length, 1);
  const backups = listPortfolioBackups({ filename });
  assert.ok(backups.length >= 1);
  const exported = exportPortfolioState({ filename });
  assert.equal(exported.userId, 'local');
  assert.equal(exported.transactions[0].type, 'buy');
  const reimported = importPortfolioState(exported, { filename });
  assert.equal(reimported.holdings[0].code, '020900');
  const restored = restorePortfolioBackup(backups[0].id, { filename });
  assert.notEqual(restored.holdings[0]?.code, '020900');
  assert.ok(restored.revision > reimported.revision);
  closeDatabase();
});
