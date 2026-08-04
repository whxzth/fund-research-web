import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeDatabase } from '../server/data/database.js';
import { buildBacktestValidation } from '../server/analytics/backtestValidation.js';
import {
  listFundDisclosures,
  listRecentSignals,
  recordBacktestRun,
  recordPortfolioRiskSnapshot,
  recordResearchRun,
  recordSignals,
  saveFundDisclosure,
} from '../server/services/professionalStore.js';

const filename = path.join(os.tmpdir(), 'fund-research-professional-' + process.pid + '-' + Date.now() + '.sqlite');
after(() => {
  closeDatabase();
  for (const suffix of ['', '-shm', '-wal']) rmSync(filename + suffix, { force: true });
});

test('professional database migration is repeatable and disclosure dates remain traceable', () => {
  closeDatabase();
  const saved = saveFundDisclosure('017437', {
    reportDate: '2026-06-30',
    announcementDate: '2026-07-21',
    source: { id: 'fixed-fixture', url: 'https://example.test/disclosure' },
    coverageRatio: 0.72,
    dataStatus: 'partial',
    holdings: [{ code: '600000', name: 'Fixed Holding', weight: 0.12 }],
    exposures: { industries: [{ name: 'Finance', weight: 0.32 }] },
  }, { filename });
  assert.equal(saved[0].reportDate, '2026-06-30');
  assert.equal(saved[0].announcementDate, '2026-07-21');
  assert.equal(saved[0].coverageRatio, 0.72);
  assert.equal(listFundDisclosures('017437', { filename })[0].source.id, 'fixed-fixture');
  saveFundDisclosure('017437', {
    reportDate: '2026-06-30',
    source: { id: 'fixed-fixture' },
    coverageRatio: 0.7,
    dataStatus: 'partial',
  }, { filename });
  assert.equal(listFundDisclosures('017437', { filename }).length, 1);
});

test('research, signal, portfolio and backtest audit records accept structured snapshots', () => {
  const governance = {
    generatedAt: '2026-08-04T08:00:00.000Z',
    status: 'partial',
    decisions: [{ horizon: 20, action: 'wait', eventProbability: 0.55, confidence: 0.4, dataCompleteness: 0.8, dataStatus: 'partial' }],
  };
  assert.equal(recordSignals('017437', governance, { filename }).inserted, 1);
  assert.equal(listRecentSignals('017437', { filename })[0].action, 'wait');
  assert.ok(recordResearchRun({ scope: 'test', subjectCode: '017437', dataAsOf: '2026-08-01', dataStatus: 'partial' }, { filename }).id > 0);
  assert.ok(recordPortfolioRiskSnapshot({ dataAsOf: '2026-08-01', dataStatus: 'partial', payload: { fixed: true } }, { filename }).id > 0);
  assert.ok(recordBacktestRun({ code: '017437', strategy: 'signal', startDate: '2026-01-01', endDate: '2026-08-01', dataStatus: 'partial' }, { filename }).id > 0);
});

test('backtest validation checks next-observation execution and exposes unavailable bias controls', () => {
  const history = Array.from({ length: 120 }, (_value, index) => ({
    date: new Date(Date.UTC(2026, 0, 1 + index)).toISOString().slice(0, 10),
    nav: 1 + index * 0.001,
  }));
  const input = {
    startDate: history[0].date,
    endDate: history.at(-1).date,
    initialCash: 1000,
    feeRate: 0.001,
    slippageRate: 0,
    taxRate: 0,
    strategy: 'signal',
  };
  const result = {
    trades: [{ signalDate: history[20].date, executionDate: history[21].date }],
    performance: { finalValue: 1100 },
  };
  const validation = buildBacktestValidation({ history, input, result, generatedAt: '2026-08-04T08:00:00.000Z' });
  assert.equal(validation.checks.noLookAhead.status, 'ready');
  assert.equal(validation.checks.benchmark.status, 'ready');
  assert.equal(validation.checks.survivorshipBias.status, 'unavailable');
  assert.match(validation.limitations.join(' '), /survivorship/);
});

