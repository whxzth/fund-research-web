import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeExposure,
  normalizeHoldingsDisclosure,
  normalizePortfolioHoldings,
  normalizePortfolioDisclosures,
  computePortfolioExposures,
  computeHoldingsOverlap,
  computeRiskContributions,
  computeStressScenarios,
  optimizeRebalance,
  buildPortfolioOptimizationReport,
} from '../server/analytics/portfolioProfessional.js';

const disclosures = [
  { code: 'A', asOf: '2026-01-31', assets: [{ name: 'equity', weight: 0.8 }], industries: [{ name: 'technology', weight: 0.6 }, { name: 'healthcare', weight: 0.2 }], regions: [{ name: 'CN', weight: 0.8 }], styles: [{ name: 'growth', weight: 0.8 }], holdings: [{ code: 'X', weight: 0.5, reportDate: '2026-01-31' }, { code: 'Y', weight: 0.3, reportDate: '2026-01-31' }] },
  { code: 'B', asOf: '2026-02-28', assets: [{ name: 'equity', weight: 0.2 }, { name: 'bond', weight: 0.8 }], industries: [{ name: 'technology', weight: 0.4 }, { name: 'finance', weight: 0.6 }], regions: [{ name: 'CN', weight: 1 }], styles: [{ name: 'value', weight: 1 }], holdings: [{ code: 'X', weight: 0.4, reportDate: '2026-02-28' }, { code: 'Z', weight: 0.5, reportDate: '2026-02-28' }] },
];

function positions() {
  return normalizePortfolioHoldings([
    { code: 'A', value: 600, returnRate: 0.1, volatility: 0.2 },
    { code: 'B', value: 400, returnPct: '-5%', volatility: 0.1 },
  ]).rows;
}

test('exposure and disclosure weights below 100% remain unknown', () => {
  const exposure = normalizeExposure([{ name: 'equity', weight: '60%' }, { name: 'bond', weight: 0.2 }, { name: 'invalid', weight: null }], { dimension: 'assets', asOf: '2026-01-31' });
  assert.equal(exposure.dataStatus, 'partial');
  assert.equal(exposure.coverageRatio, 0.8);
  assert.deepEqual(exposure.items.map((item) => item.normalizedWeight), [0.6, 0.2]);
  assert.equal(normalizeExposure(null, { dimension: 'styles' }).dataStatus, 'unavailable');
  const underlying = normalizeHoldingsDisclosure([{ code: 'X', weight: 0.3 }, { code: 'Y', weight: 0.25 }], { code: 'A' });
  assert.equal(underlying.coverageRatio, 0.55);
  assert.deepEqual(underlying.rows.map((row) => row.normalizedWeight), [0.3, 0.25]);
});

test('structured disclosure wrappers and explicit coverage are normalized', () => {
  const exposure = normalizeExposure({ items: [{ name: 'equity', weight: 0.4 }], coverageRatio: 0.7, dataStatus: 'partial', asOf: '2026-01-31' }, { dimension: 'assets' });
  assert.equal(exposure.dataStatus, 'partial');
  assert.equal(exposure.coverageRatio, 0.7);
  assert.equal(exposure.items[0].normalizedWeight, 0.4);
  const holding = normalizeHoldingsDisclosure({ rows: [{ code: 'X', weight: 0.3 }], coverageRatio: 0.6, asOf: '2026-01-31' }, { code: 'A' });
  assert.equal(holding.coverageRatio, 0.6);
  assert.equal(holding.rows[0].normalizedWeight, 0.3);
});
test('asset exposure, report-date mismatch, overlap and hidden concentration are explicit', () => {
  const map = normalizePortfolioDisclosures(disclosures).records;
  const current = positions();
  const exposure = computePortfolioExposures(current, map);
  assert.equal(exposure.assets.dataStatus, 'partial');
  assert.ok(Math.abs(exposure.assets.items.find((item) => item.label === 'equity').weight - 0.56) < 1e-8);
  assert.ok(Math.abs(exposure.assets.coverageRatio - 0.88) < 1e-8);
  const overlap = computeHoldingsOverlap(current, map, { hiddenConcentrationThreshold: 0.4 });
  assert.equal(overlap.dataStatus, 'partial');
  assert.ok(Math.abs(overlap.coverageRatio - 0.84) < 1e-8);
  assert.equal(overlap.hiddenConcentration.items[0].securityId, 'X');
  assert.ok(Math.abs(overlap.hiddenConcentration.items[0].weight - 0.46) < 1e-8);
  assert.match(overlap.limitations.join(' '), /disclosure-date mismatch/);
});

test('return, loss and standalone risk contributions preserve missing values', () => {
  const result = computeRiskContributions(positions());
  assert.equal(result.dataStatus, 'ready');
  assert.ok(Math.abs(result.totalReturn - 0.04) < 1e-8);
  assert.ok(Math.abs(result.totalLoss - 0.02) < 1e-8);
  assert.ok(Math.abs(result.totalStandaloneVolatility - 0.16) < 1e-8);
  const missing = computeRiskContributions(normalizePortfolioHoldings([{ code: 'C', value: 100 }]).rows);
  assert.equal(missing.dataStatus, 'partial');
  assert.equal(missing.totalReturn, null);
});

test('stress scenario shocks only the disclosed fraction', () => {
  const map = normalizePortfolioDisclosures(disclosures).records;
  const result = computeStressScenarios(positions(), map, [{ id: 'asset-down', assetShocks: { equity: -0.2, bond: -0.05 } }, { id: 'direct', shocksByCode: { A: -0.1, B: -0.1 } }]);
  assert.equal(result.scenarios[0].dataStatus, 'partial');
  assert.ok(Math.abs(result.scenarios[0].coveredWeight - 0.88) < 1e-8);
  assert.ok(Math.abs(result.scenarios[0].unknownWeight - 0.12) < 1e-8);
  assert.ok(Math.abs(result.scenarios[0].change - (-128)) < 1e-8);
  assert.equal(result.scenarios[1].dataStatus, 'ready');
  assert.ok(Math.abs(result.scenarios[1].changeRate + 0.1) < 1e-8);
});

test('rebalance constraints, turnover and fee calculation degrade transparently', () => {
  const readyCandidate = optimizeRebalance({ positions: positions(), targetWeights: { A: 0.5, B: 0.5 }, fees: { buyRate: 0.001, sellRate: 0.001 } });
  assert.equal(readyCandidate.feasible, true);
  assert.equal(readyCandidate.status, 'degraded');
  assert.equal(readyCandidate.trades.length, 2);
  assert.ok(Math.abs(readyCandidate.fees.total - 0.2) < 1e-8);
  assert.equal(readyCandidate.cashCheck.sufficient, false);
  const limited = optimizeRebalance({ positions: positions(), targetWeights: { A: 0.2, B: 0.8 }, constraints: { turnoverCap: 0.1 }, fees: { buyRate: 0.001, sellRate: 0.001 } });
  assert.equal(limited.status, 'degraded');
  assert.ok(Math.abs(limited.turnover.projected - 0.1) < 1e-8);
});

test('infeasible bounds and exposure caps withhold executable trades', () => {
  const impossible = optimizeRebalance({ positions: positions(), targetWeights: { A: 0.5, B: 0.5 }, constraints: { minWeights: { A: 0.8, B: 0.8 } }, fees: { buyRate: 0.001, sellRate: 0.001 } });
  assert.equal(impossible.feasible, false);
  assert.equal(impossible.status, 'degraded');
  assert.equal(impossible.trades.length, 0);
  const map = normalizePortfolioDisclosures(disclosures).records;
  const cap = optimizeRebalance({ positions: positions(), targetWeights: { A: 0.8, B: 0.2 }, constraints: { maxExposure: { assets: { equity: 0.5 } } }, disclosuresByCode: map, fees: { buyRate: 0.001, sellRate: 0.001 } });
  assert.equal(cap.feasible, false);
  assert.equal(cap.trades.length, 0);
  assert.ok(cap.violations.some((item) => item.type === 'maximum-exposure'));
});

test('incomplete exposure data degrades a constrained candidate', () => {
  const partialMap = normalizePortfolioDisclosures([disclosures[0]]).records;
  const result = optimizeRebalance({
    positions: positions(),
    targetWeights: { A: 0.5, B: 0.5 },
    constraints: { maxExposure: { assets: { equity: 0.9 } } },
    disclosuresByCode: partialMap,
    fees: { buyRate: 0.001, sellRate: 0.001 },
  });
  assert.equal(result.dataStatus, 'partial');
  assert.equal(result.status, 'degraded');
  assert.match(result.warnings.join(' '), /cannot be fully verified/);
});
test('full report has traceable contract metadata and section degradation', () => {
  const report = buildPortfolioOptimizationReport({ holdings: [{ code: 'A', value: 600, returnRate: 0.1, volatility: 0.2 }, { code: 'B', value: 400, returnPct: '-5%', volatility: 0.1 }], disclosures, targetWeights: { A: 0.5, B: 0.5 }, fees: { buyRate: 0.001, sellRate: 0.001 }, stressScenarios: [{ id: 'down', defaultShock: -0.1 }], asOf: '2026-03-01', now: '2026-03-02T00:00:00Z' });
  assert.equal(report.contractVersion, 'portfolio-professional-contract-v1');
  assert.equal(report.asOf, '2026-03-01');
  assert.equal(report.generatedAt, '2026-03-02T00:00:00Z');
  assert.equal(report.dataStatus, 'partial');
  assert.ok(report.versions.module);
  assert.ok(Array.isArray(report.warnings));
  assert.ok(Array.isArray(report.limitations));
  assert.ok(report.exposures.assets && report.holdingsDisclosure.hiddenConcentration && report.optimization.fees);
});

